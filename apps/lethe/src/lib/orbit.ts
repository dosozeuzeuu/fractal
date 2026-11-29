import {
  createPublicClient,
  defineChain,
  encodeFunctionData,
  http,
  parseAbi,
  parseAbiItem,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import type { AppConfig, OrbitConfig } from './config';

/**
 * Elysium's canonical bridge (Arbitrum Orbit, parent chain HyperEVM), used privately:
 *  - in:  a retryable ticket on HyperEVM calls vault.shield on Elysium, so the deposit becomes a note
 *         without the wallet ever acting on Elysium;
 *  - out: the vault pays the OrbitBridgeAdapter, which withdraws through ArbSys to a HyperEVM address;
 *         once the rollup confirms it, anyone executes it on HyperEVM's Outbox.
 * The claim path below was checked against live Elysium withdrawals: the proof's root matches the
 * Outbox root of the latest confirmed assertion.
 */

const NODE_INTERFACE = '0x00000000000000000000000000000000000000C8' as Address;
const ARB_SYS = '0x0000000000000000000000000000000000000064' as Address;

const inboxAbi = parseAbi([
  'function createRetryableTicket(address to, uint256 l2CallValue, uint256 maxSubmissionCost, address excessFeeRefundAddress, address callValueRefundAddress, uint256 gasLimit, uint256 maxFeePerGas, bytes data) payable returns (uint256)',
]);
const vaultShieldAbi = parseAbi(['function shield(uint256 stub, bytes ciphertext) payable']);
const rollupAbi = parseAbi([
  'function latestConfirmed() view returns (bytes32)',
  'function getAssertion(bytes32 assertionHash) view returns ((uint64 firstChildBlock, uint64 secondChildBlock, uint64 createdAtBlock, bool isFirstChild, uint8 status, bytes32 configHash))',
]);
const outboxAbi = parseAbi([
  'function isSpent(uint256 index) view returns (bool)',
  'function roots(bytes32) view returns (bytes32)',
  'function executeTransaction(bytes32[] proof, uint256 index, address l2Sender, address to, uint256 l2Block, uint256 l1Block, uint256 l2Timestamp, uint256 value, bytes data)',
]);
const nodeInterfaceAbi = parseAbi([
  'function constructOutboxProof(uint64 size, uint64 leaf) view returns (bytes32 send, bytes32 root, bytes32[] proof)',
]);
const l2ToL1Event = parseAbiItem(
  'event L2ToL1Tx(address caller, address indexed destination, uint256 indexed hash, uint256 indexed position, uint256 arbBlockNum, uint256 ethBlockNum, uint256 timestamp, uint256 callvalue, bytes data)',
);

export function parentClient(o: OrbitConfig): PublicClient {
  const chain = defineChain({
    id: o.parentChainId,
    name: o.parentName,
    nativeCurrency: { name: 'Hype', symbol: 'HYPE', decimals: 18 },
    rpcUrls: { default: { http: [o.parentRpc] } },
  });
  return createPublicClient({ chain, transport: http(o.parentRpc) }) as PublicClient;
}

// ------------------------------------------------------------------ bridge in

/** Gas the retryable may use on Elysium for vault.shield (measured well under this); unused gas is refunded. */
export const RETRYABLE_GAS_LIMIT = 1_000_000n;

export interface BridgeInTx {
  to: Address;
  data: Hex;
  value: bigint;
  /** What the gas side of the ticket costs at most (refunded on Elysium if unused) */
  maxFees: bigint;
}

/**
 * The HyperEVM transaction that bridges `amount` HYPE straight into a new note: a retryable ticket to
 * the vault's `shield(stub, ciphertext)`. Refunds of unused fees, and the amount itself if the ticket
 * were never redeemed, go to `refundTo` on Elysium.
 */
export async function bridgeInTransaction(
  c: AppConfig,
  elysium: PublicClient,
  amount: bigint,
  shield: { stub: bigint; ciphertext: Hex },
  refundTo: Address,
): Promise<BridgeInTx> {
  const o = c.orbit!;
  const parent = parentClient(o);
  const data = encodeFunctionData({ abi: vaultShieldAbi, functionName: 'shield', args: [shield.stub, shield.ciphertext] });
  const [block, l2GasPrice] = await Promise.all([parent.getBlock({ blockTag: 'latest' }), elysium.getGasPrice()]);
  const baseFee = block.baseFeePerGas ?? 0n;
  const dataLength = BigInt((data.length - 2) / 2);
  // Inbox.calculateRetryableSubmissionFee = (1400 + 6 * dataLength) * baseFee; 3x headroom, the excess is refunded.
  const maxSubmissionCost = (1400n + 6n * dataLength) * (baseFee > 0n ? baseFee : 1n) * 3n;
  const maxFeePerGas = l2GasPrice * 2n > 100_000_000n ? l2GasPrice * 2n : 100_000_000n;
  const maxFees = maxSubmissionCost + RETRYABLE_GAS_LIMIT * maxFeePerGas;
  return {
    to: o.inbox,
    data: encodeFunctionData({
      abi: inboxAbi,
      functionName: 'createRetryableTicket',
      args: [c.vault, amount, maxSubmissionCost, refundTo, refundTo, RETRYABLE_GAS_LIMIT, maxFeePerGas, data],
    }),
    value: amount + maxFees,
    maxFees,
  };
}

// ----------------------------------------------------------------- bridge out

export interface Withdrawal {
  position: bigint;
  caller: Address;
  destination: Address;
  arbBlockNum: bigint;
  ethBlockNum: bigint;
  timestamp: bigint;
  value: bigint;
  data: Hex;
  txHash: Hex;
  status: 'waiting' | 'ready' | 'claimed';
}

/** Send count of the latest L2 block the rollup has confirmed on HyperEVM, with that block's time. */
export async function confirmedSendCount(c: AppConfig, elysium: PublicClient): Promise<{ sendCount: bigint; timestamp: number }> {
  const o = c.orbit!;
  const parent = parentClient(o);
  const hash = await parent.readContract({ address: o.rollup, abi: rollupAbi, functionName: 'latestConfirmed' });
  const node = await parent.readContract({ address: o.rollup, abi: rollupAbi, functionName: 'getAssertion', args: [hash] });
  const at = `0x${node.createdAtBlock.toString(16)}` as Hex;
  // The assertion's AssertionCreated event (topic1 = its hash) holds the after-state: words 13 and 14 of
  // its static data are the confirmed L2 block hash and send root.
  const logs = (await parent.request({
    method: 'eth_getLogs',
    params: [{ address: o.rollup, topics: [null, hash], fromBlock: at, toBlock: at }],
  })) as { data: Hex }[];
  if (!logs.length) throw new Error('Could not read the rollup’s confirmed state.');
  const word = (i: number) => `0x${logs[0].data.slice(2 + i * 64, 2 + (i + 1) * 64)}` as Hex;
  const blockHash = word(13);
  const sendRoot = word(14);
  const block = (await elysium.request({ method: 'eth_getBlockByHash', params: [blockHash, false] })) as
    | { sendCount?: Hex; sendRoot?: Hex; timestamp: Hex }
    | null;
  if (!block?.sendCount || block.sendRoot?.toLowerCase() !== sendRoot.toLowerCase()) {
    throw new Error('Could not match the rollup’s confirmed state to an Elysium block.');
  }
  return { sendCount: BigInt(block.sendCount), timestamp: Number(BigInt(block.timestamp)) };
}

/** Bridge-outs from the vault to `destination`, newest first, with their claim status. */
export async function withdrawalsTo(c: AppConfig, elysium: PublicClient, destination: Address): Promise<Withdrawal[]> {
  const o = c.orbit!;
  const logs = await elysium.getLogs({
    address: ARB_SYS,
    event: l2ToL1Event,
    args: { destination },
    fromBlock: BigInt(c.startBlock),
    toBlock: 'latest',
  });
  const mine = logs.filter((l) => l.args.caller?.toLowerCase() === o.adapter.toLowerCase());
  if (!mine.length) return [];
  const parent = parentClient(o);
  const { sendCount } = await confirmedSendCount(c, elysium);
  const out: Withdrawal[] = [];
  for (const l of mine) {
    const a = l.args;
    const spent = await parent.readContract({ address: o.outbox, abi: outboxAbi, functionName: 'isSpent', args: [a.position!] });
    out.push({
      position: a.position!,
      caller: a.caller!,
      destination: a.destination!,
      arbBlockNum: a.arbBlockNum!,
      ethBlockNum: a.ethBlockNum!,
      timestamp: a.timestamp!,
      value: a.callvalue!,
      data: a.data!,
      txHash: l.transactionHash!,
      status: spent ? 'claimed' : a.position! < sendCount ? 'ready' : 'waiting',
    });
  }
  return out.sort((x, y) => Number(y.position - x.position));
}

/** The HyperEVM transaction that pays out a confirmed withdrawal (anyone may send it). */
export async function claimTransaction(c: AppConfig, elysium: PublicClient, w: Withdrawal): Promise<{ to: Address; data: Hex; value: bigint }> {
  const o = c.orbit!;
  const { sendCount } = await confirmedSendCount(c, elysium);
  if (w.position >= sendCount) throw new Error('This withdrawal is not confirmed on HyperEVM yet.');
  const [, root, proof] = await elysium.readContract({
    address: NODE_INTERFACE,
    abi: nodeInterfaceAbi,
    functionName: 'constructOutboxProof',
    args: [sendCount, w.position],
  });
  const known = await parentClient(o).readContract({ address: o.outbox, abi: outboxAbi, functionName: 'roots', args: [root] });
  if (/^0x0+$/.test(known)) throw new Error('HyperEVM does not know this withdrawal’s root yet. Try again shortly.');
  return {
    to: o.outbox,
    data: encodeFunctionData({
      abi: outboxAbi,
      functionName: 'executeTransaction',
      args: [proof as Hex[], w.position, w.caller, w.destination, w.arbBlockNum, w.ethBlockNum, w.timestamp, w.value, w.data],
    }),
    value: 0n,
  };
}

/** True if `address` has contract code on the parent chain (it might refuse the payout). */
export async function isParentContract(c: AppConfig, address: Address): Promise<boolean> {
  const code = await parentClient(c.orbit!).getCode({ address });
  return !!code && code !== '0x';
}

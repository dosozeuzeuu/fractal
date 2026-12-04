# Fees and limits

| Action | Lethe fee |
| --- | --- |
| Shield | Free |
| Bridge in from HyperEVM | Free |
| Send privately | Free |
| Payment links and receipts | Free |
| Trade in the terminal | 0.3%, plus the pool's own fee |
| Withdraw on Elysium | 1% |
| Bridge out to HyperEVM | 1% |

**Gas.** Private moves pay gas from your private balance through the relayer, so your wallet never has to appear. Elysium gas is paid in HYPE and is small.

**Limits.**

* Exits above **1,000 HYPE** are held for **24 hours** before they pay out. During that window a guardian can stop an exit that looks like an attack.
* The vault holds at most **5,000 HYPE** in total for now. The cap will rise as Lethe matures.
* Bridging out to HyperEVM uses Elysium's canonical bridge, which pays out after its challenge period, usually a day or two.

The 1% exit fee and the 24-hour hold are fixed in the vault contract (`EXIT_FEE_BPS = 100`, `LARGE_EXIT_DELAY = 24 hours`). The trade fee can be set by the admin but never above 1%.

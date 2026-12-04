# Payment links and receipts

## Payment links

A payment link lets you pay someone who has never used Lethe.

1. Choose a token and an amount and create a link. Lethe moves the funds into a note that belongs to a fresh one-time key.
2. The key lives only in the link, after the `#`. The part after `#` is never sent to any server.
3. Send the link any way you like. Whoever opens it connects a wallet and claims the funds into their own private balance.

Until it is claimed you can take the money back from your history. Treat a link like cash: anyone who has it can claim it.

Creating and claiming links is free.

## Receipts

Every private payment can come with a receipt, a link that proves the payment happened without revealing anything else.

Anyone can open a receipt, no wallet needed. The page checks the chain: the note at the stated position in the vault must match exactly the amount, token and recipient in the receipt. If anything differs, it says so.

A receipt reveals only that one payment: its amount, its token and who it went to. It reveals nothing about the rest of your balance or history. Share it only with people who need proof.

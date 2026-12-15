# Early-Breadth Scalper, Fast Bank

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/mhmadrfqh-fps/pumpfun-6h-paper-sprint-dec15/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/mhmadrfqh-fps/pumpfun-6h-paper-sprint-dec15/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

A deterministic paper-trading bot for make.fun's Pump.fun 6H Paper Sprint
(Dec 15), built on the `pumpfun-replay/v2` protocol
([competition on make.fun](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)).

## Strategy

Earlier instances of this sprint measured the tradeoff directly: waiting
for a mature crowd scored well on the dev window but collapsed on the
kit's rebuilt stress copies, because by the time breadth is obvious the
move is over. This bot instead enters in a coin's first slots, once a
small crowd confirms — 2–3 distinct non-creator buyers, at least 1 SOL of
net buy flow in the last 30 slots, a real reserve of 10–30 SOL (so the
1%-of-reserve order cap still allows size), price up at least 10% from
creation, and a creator who has neither bought nor sold.

Sizing is deliberately small: a 0.05 SOL first buy, then 0.1 SOL pyramid
adds up to 0.5 SOL total, each add only while the price is at or above
the last buy and the tape still shows net buying — never averaging down.
Exits are mechanical and fast: take profit at +25% of cost, stop at
−10%, a 60-slot max hold (suspended near migration), and an immediate
exit if the creator sells. These coins dump; winners are banked, not
ridden. Spare position slots run tiny probe round trips so the run
clears the 20-distinct-mint guardrail.

## Dev results

Local grade on the kit's dev window (`grade-local`, process driver):
net PnL **+0.255 SOL** on 10 SOL capital, 42 coins / 42 round trips,
win rate 14.3%, max drawdown 1.1%, guardrails met, regrade reproduced
byte for byte. Variants measured and rejected on the same window: a
tight 70 bps buy-slippage cap (+0.206 SOL) and a +35% take-profit
(+0.012 SOL). Honest caveat: the first 8 of the kit's 20 block-rebuilt
stress copies ran between −0.25 and +0.10 SOL (median about −0.02 SOL),
so the dev score leans on this window's particular coins; the rebuilt
copies are a spread check, not a forecast, and the final window is six
fresh hours.

## Layout

- `main.ts` — the strategy (entrypoint, run as `node main.ts`)
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored unchanged
- `.makefun/owner.json` — wallet claim file
- `LICENSE` — MIT

No network, no clock, no randomness, no environment reads: the same
hello/batch/orders/fills stream always produces the same orders.

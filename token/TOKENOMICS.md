# NPCS — Tokenomics

NPCS has **no tokenomics in the crypto sense** — by design. No distribution,
no vesting, no emissions, no staking, no governance. What it has instead is
**three invariants**: the complete, testable description of what the token is
worth and who may hold it. They are the **design**. Below is what enforces
each one today.

## 0 · What is enforced today (#43)

| Invariant | Arithmetic | Enforced on-chain? |
|---|---|---|
| **I1** backing (`supply == deposits × 10⁶`) | nothing to compute | ❌ **Not yet.** The program exists: `npcs-treasury` (#148: `deposit` mints 1:1, `redeem` burns at the published NAV, permissionless `reconcile`) is deployed on devnet at `4Bsz…ut1y` but **not initialized** — the NPCS mint authority is still the Squads vault until Squads proposal #5 executes ([DEPLOYMENTS.md](../DEPLOYMENTS.md)). Until then I1 is enforced by process and event evidence (doc 09 §12). Devnet: supply 1.000000 = 1 USDC deposited by hand into the vault sleeve account (#171) |
| **I2** NAV | ✅ implemented and tested in `credit-math` (`nav.rs`); the NAV publisher (`services`) runs the same arithmetic off-chain, pinned to the crate's vectors | ⚠️ **Published, not recomputed.** `mark-engine` is live on devnet (#137, #192) and stores each NAV through `publish_nav`, which checks the publisher set but not a SAS attestation of the inputs. NAV #1 = 1.000000 was published to the NPCS feed (#191) |
| **I3** eligibility | ✅ (#122): SAS read, governor, lot ledger, block-list, Token ACL hooks; deployed (#170) | ✅ **Yes, on the devnet mint (#171).** Freeze authority = Token ACL MintConfig → credit-gate `5ycY…X6XX`; a holder thaws only after SAS attestations + `validate` (holder `BJL7…2EMh` did, tx `2SJryCq3…FvBUPXK`). `holder_cap` (8) and 7-day lot seasoning are enforced by the gate. Gap: the MintConfig authority `7Udt…` can still freeze/thaw by hand until it moves to Squads |

I3 is the only invariant a program enforces end to end today. Until the
MintConfig authority and the treasury hand-over move to Squads, I1 and the
manual freeze/thaw path still rest on the operators of single keys — the
shape doc 09 §2.1 warns about — so the diagram below is the target, not the
current state.

---

## 1 · The three invariants (target design)

```mermaid
flowchart TB
    subgraph I1["I1 · BACKING — what exists"]
        A["USDC deposit<br/>confirmed in sleeve"] -->|"|mint 1:1<br/>Squads 2-of-2 (P1; bootstrap key today)|"| S["NPCS supply<br/>(base units)"]
        S -->|"|redemption burn<br/>at published NAV|"| R["USDC out of sleeve"]
        S --- N1["supply_base == deposits_usdc × 10⁶<br/>at all times"]
    end

    subgraph I2["I2 · NAV — what it is worth"]
        T["treasury value<br/>(devnet: 1 USDC sleeve<br/>behind 1.000000 NPCS)"] --> G["nav_gross<br/>= floor(treasury × 10¹² ÷ supply)"]
        G --> F["fee accrual<br/>= floor(nav × 10bps × Δt ÷ year)"]
        F --> P["nav_published = nav_gross − fee<br/>→ SAS-attested weekly mark"]
    end

    subgraph I3["I3 · ELIGIBILITY — who may hold"]
        ATT["SAS attestation<br/>kyc · accredited · jurisdiction<br/>investor_id · expiry"] --> GATE["credit-gate thaw<br/>(PILOT_506C_TEST policy)"]
        GATE --> LOTS["lot ledger:<br/>restriction_expiry = acquired + 7d"]
        GATE --> CAP["governor:<br/>≤ 8 distinct investor_ids"]
    end

    I1 --> I2
    I3 -->|"every holder<br/>passed I3"| S
```

## 2 · The exact math (integer, u128, floor-against-initiator)

The I2 formulas below are implemented in `../programs/credit-math` (unit tests
plus property suites × 512 fuzz cases; run `cargo test -p credit-math`). I1 and
I3 are specifications with no implementation yet (§0). NAV is carried at **pico precision (10¹² per whole
NPCS)** — a decision the test suite forced: the weekly fee is ≈ 19.18 µUSDC per
NPCS, and a 6dp NAV truncates up to 1 µUSDC of it (~5%) at every publish.

| # | Formula | Note |
|---|---|---|
| I1 | `supply_base == deposits_usdc_micros` | 6dp both sides; mint only on confirmed deposit, burn only on redemption execution |
| I2a | `nav_gross_pico = floor(treasury_micros × 10¹² ÷ supply_base)` | the weekly mark from real money |
| I2b | `fee_pico = floor(nav_gross × fee_bps × Δt ÷ (10⁴ × 31,536,000))` | 10bps/yr, Julian year clock |
| I2c | `nav_published = nav_gross − fee` | never inflating; publisher floors against itself |
| I3 | `restriction_expiry = acquired_ts + 604_800` | compressed Rule-144 analog; real constants are per-market config. **Specified, not implemented**: no lot ledger exists yet |

**Worked example at pilot scale** ($3,000.00 sleeve → 3,000 NPCS, weekly Δt):

```
nav_gross   = floor(3_001_234_567 × 10¹² ÷ 3_000_000_000) = 1_000_411_522_333 pico   (1.000411522333 NPCS)
fee(7d)     = floor(1_000_411_522_333 × 10 × 604_800 ÷ 315_360_000_000) =     19_178_082 pico   (0.000019178082)
nav_pub     = 1_000_411_522_333 − 19_178_082              = 1_000_392_344_251 pico   (1.000392344251)
```

**Honesty note (do not fake this in demos):** $3K at 5–8% APY ≈ **$3–5/month**
of NAV drift. Marks move in the 4th–6th decimal — that exercises every code
path (states, haircuts, protective marks, waterfall math) but no dramatic
markdown occurs naturally. Loss-event demos are devnet drills labeled
`ADMIN_DRILL`; mainnet marks are never faked (SRS decision, 24 Sep 2026).

## 3 · Where the *interesting* money math lives

The token's economics are intentionally boring (1:1, floor, gate). The
mechanism's economics — the part being proven — is downstream:

```mermaid
flowchart LR
    NPCS["NPCS<br/>(3 boring invariants)"] --> AE["auction-engine<br/>uniform-price clearing:<br/>max volume → min imbalance<br/>→ nearest mark → lowest price"]
    NPCS --> QC["queue-claim<br/>PV = Σ E[fillₜ] × dᵗ<br/>claim behind a 5%/qtr gate<br/>prices ~850–950bps under NAV"]
    NPCS --> LF["liquidity-facility<br/>advance ≤ 50% of MARK_PROTECTIVE<br/>interest: floor(P × 1200bps × Δt ÷ year)"]
    NPCS --> TE["tranche-engine<br/>6-line cash waterfall +<br/>bottom-up loss waterfall,<br/>exact conservation"]
    AE --> CM["credit-math<br/>unit + property suites<br/>round against the initiator, always"]
    QC --> CM
    LF --> CM
    TE --> CM
```

## 4 · What NPCS deliberately has none of

| Mechanism | Why absent |
|---|---|
| Protocol token distribution | A token on a securities venue creates a second securities problem (K5/L24). Committed: none in v1. Future path = equity/convertible grants |
| Fee capture / buybacks | v1 revenue is issuer economics + data product; trading fees can't fund a securities venue (06 §13) |
| Governance | Governance of a 2-person pilot is theater; hard prudential bounds are on-chain ceilings instead |
| Emissions / staking / rewards | NPCS is a fund share, not an incentive asset; yield is real sleeve appreciation |

If a NUNDINA protocol token ever ships (v2/v3), it needs counsel clearance, a
real job (governance over bounds, keeper bonds, data access rights), and
decentralized participants to govern. The schema hygiene being kept now
(versioned events, model-versioned marks) is what would let it layer on
without re-architecture.

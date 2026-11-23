# V6 Research & Mathematical Design: Game-Theoretic "Amon Challenge" (`虚空投影` & `Outworld Sovereign`) Intelligence Scoring + Capped-Defense Spillover Skill Engine

## 1. Motivation & Core Problem Statement

In V5, `computeBoardValuation` (`valuation_math.ts`) evaluated player power strictly from **static pre-combat net worth** (`boardUnitsGold + activeItemsGold + paidOmgGold`), and `modifier_ot_astral_projection` (`ot_modifiers.ts`) applied only linear HP/Attack percentages plus `0..3` clones. That created two structural flaws:

1. **Blindness to `0`-Troop `SOLO_COMMANDER` Synergy & Empirical Combat Mastery**:
   - A `SOLO_COMMANDER` (`K = 0` troops, one hyper-built hero) who rolled broken `0`-Gold `<= currentTier` OMG skill combinations and Milestone Timewarp Shards could vaporize waves in `4s` while losing `< 5%` HP and `0` flasks, yet still report `V <= 100` (`0%` projection).
   - Conversely, an unoptimized high-gold lineup that barely survived in `50s` at `12%` HP after burning all flasks, mana, and `5/6` minions was over-penalized by static wealth.
2. **Defense Singularity & Stat-Sponge Risk**:
   - Scaling generic percentage damage reduction (`INCOMING_DAMAGE_PERCENTAGE`) or uncapped Magic Resistance creates asymptotic singularities ($\text{EHP} = H / (1 - R) \to \infty$ as $R \to 100\%$, or additive `INCOMING_DAMAGE_PERCENTAGE` summing past `-100%` invulnerability alongside Edicts/Shields).
   - Once Armor and Magic Resistance reach interactive counterplay ceilings, surplus difficulty budget should **spill over (`100%` marginal conversion)** into **discrete new Passive and Active Boss/Elite skills** rather than degenerate immunity walls.

---

## 2. Literature & Open-Source Foundations

### 2.1 Bayesian State-Space Skill Filtering, Survival/Clear-Time Hazards & Anti-Sandbagging
- **Duffield, Power & Rimella (2024)**, *"A State-Space Perspective on Modelling and Inference for Online Skill Rating"*, `arXiv:2308.02414` (*JRSS-C*): Unifies Glicko-2 (Glickman 2001) and TrueSkill Through Time (Herbrich et al. 2006; Dangauthier et al. 2007) as scalar state-space Kalman updates over latent performance residuals.
- **González-Duque, Palm & Risi (2021)**, *"Fast Game Content Adaptation Through Bayesian-based Player Modelling"*, `arXiv:2105.08484` (*IEEE CoG*): Models Roguelike room clear-times via log-normal survival residuals $\ln(T_{\text{base}} / T_{\text{clear}})$ to adapt encounter difficulty in $< 5$ rooms.
- **Tang et al. (2025)** (`arXiv:2508.13189`) & **Ohigashi et al. (2026)** (`arXiv:2604.06034`): Establish exact mathematical duality between Cox proportional-hazards survival rates (wave-clear speed) and Bradley-Terry / Plackett-Luce latent combat power.
- **Ebtekar & Liu (2021)**, *"An Elo-like System for Massive Multiplayer Competitions (Elo-MMR)"*, `arXiv:2101.00400` (*WWW '21*) & **Hunicke (2005)** (*ACM ACE*, *Hamlet* inventory/vitality DDA): Formalize **incentive compatibility (no-sandbagging monotonicity)** and multi-resource expenditure (HP drawdown, mana, consumables) in dynamic difficulty adjustment.

### 2.2 Helmbold–Lanchester Attrition Laws (Unifying Solo Hero vs Wide Army)
- **MacKay (2006)**, *"Lanchester combat models"*, `arXiv:math/0606300`; **Helmbold (1965)** (*Operations Research*); **Uriarte & Ontañón (2016)**, `arXiv:1605.05305` (*IEEE ToG*):
  - **Solo Commander (`K = 0`)** obeys **Lanchester's Linear Law** ($p = 1$): fractional combat power expended scales linearly with Commander vitality drawdown ($1 - h_{\min}$, $1 - h_{\text{end}}$), mana/cooldown burn, and flask consumption.
  - **Wide Squad (`K = 4..6`)** obeys **Lanchester's Square Law** ($p = 2$): surviving army combat effectiveness scales quadratically with surviving unit fraction $(N_{\text{alive}} / N_0)^2$.
  - **Helmbold's Generalized Exponent $p(K) = 1 + \min(1, K/4) \in [1.0, 2.0]$** smoothly bridges `SOLO_COMMANDER` ($K=0$), `HYBRID_FRONTLINE` ($1 \le K \le 3$), and `MARSHAL` ($4 \le K \le 6$).

### 2.3 Capped Water-Filling, Colonel Blotto Defense & Open-Source Mutator Directors
- **Wang & Lu (2015)**, *"Projection onto the capped simplex"*, `arXiv:1503.01002`; **Liu et al. (2024)**, *"Stackelberg vs. Nash in the Lottery Colonel Blotto Game"*, `arXiv:2410.07690`; **McKelvey & Palfrey (1995)** (*Quantal Response Equilibrium*).
- **Open-Source & Unpacked Dota 2 Arcade Directors**:
  - **StarCraft II Co-op *Amon* Brutal+ Point-Buy** (`FluffyMaguro/SC2_Coop_Overlay`, `MutatorsMod`): Spends discrete difficulty points across mutually exclusive mutator buckets so solo/commander builds never suffer stacked hard-stunlocks.
  - **Risk of Rain 2 `CombatDirector` & Hades *Pact of Punishment***: Convert surplus threat credits past stat caps into qualitative Elite perks (*Benefits Package*) and staged Boss phase skills (*Extreme Measures* at `66%` / `33%` HP).
  - **Unpacked `2483181385_aghanims_labyrinth3` (`world_connector_effect_config.kv`, `aghanim2_creature_abilities.kv`) & `3670933539_omg_myriad_forge` (`boss_units.txt`)**: Gate ascension affixes by `creaturetype` (Captain vs Act Boss), mount creature-safe C++ spells directly onto `npc_dota_creature`, and inject Boss counter-abilities at `100% / 66% / 33%` HP transitions.

---

## 3. Exact V6 Mathematical Formulation (`amon_director.ts`)

### 3.1 Mode-Aware Hybrid Prior $S_{\text{prior}}(r)$
Starting from `V_econ(r)` (`computeBoardValuation`), we incorporate non-gold OMG kit synergy, tier ratchets, and Milestone Shards weighted by $\omega_{\text{mode}}(K)$ (`1.35` for `K=0` Solo, `1.00..0.84` for `K=1..3` Hybrid, `0.62` for `K=4..6` Marshal):
$$S_{\text{prior}}(r) = V_{\text{econ}}(r) + \omega_{\text{mode}}(K)\Big[5.0\,\big(N_{\text{shard}} - 2\lfloor r/4\rfloor\big)_+ + 8\,\mathbb{I}_{\text{scepter}} + 5\,\mathbb{I}_{\text{shard}} + 6\,N_{\text{scoreSlots}} + 9\,\Phi_{\text{syn}}(\text{OMG})\Big]$$
On-curve Equilibrium is $S_0 = 100$ with **Lean Knee $S_{\text{knee}} = 108$** (`0%` projection and `0` appended skills for $S_{\text{threat}} \le 108$).

### 3.2 Baseline Timetable $T_{\text{base}}(r, \tau)$ & Sandbag-Proof Clear-Speed Residual $z_{\text{spd}}$
For round $r \in \{1..12\}$ and room tag $\tau$:
$$T_{\text{base}}(r, \tau) = \kappa_\tau \cdot (9.0 + 1.20\,r), \qquad \kappa_\tau = \begin{cases} 1.00, & \text{NORMAL} \\ 1.28, & \text{ELITE} \\ 1.52, & \text{TRIAL} \\ 1.58, & \text{ANOMALY} \end{cases}$$
Using a zero-allocation `16`-slot (`4.0s`) rolling damage ring buffer $D_{\text{peak},4\text{s}}$ and the `75%`-wave-HP depletion timestamp $T_{75}$ measured from first contact $t_{\text{contact}} = \min(t_{\text{firstHit}}, 3.5\text{s})$:
$$\widehat{T}_{75} = \frac{4}{3}(T_{75} - t_{\text{contact}}), \qquad \widehat{T}_{\text{peak}} = 1.35 \cdot \frac{4.0\,H_{\text{wave},0}}{\max(1,\, D_{\text{peak},4\text{s}})}, \qquad T_{\text{eff}} = \min\!\big(T_{\text{actual}},\, \max(\widehat{T}_{75},\, \widehat{T}_{\text{peak}})\big)$$
$$z_{\text{spd}, r} = \operatorname{clamp}\!\left(\ln\!\frac{T_{\text{base}}(r, \tau)}{\max(2.0,\, T_{\text{eff}})},\ -1.10,\ +1.75\right)$$
Stalling on the final creep inflates $T_{\text{actual}}$ while leaving $\widehat{T}_{75}$ and $\widehat{T}_{\text{peak}}$ invariant, eliminating sandbagging incentives (`arXiv:2101.00400`).

### 3.3 Helmbold–Lanchester Multi-Resource Attrition Efficiency $\eta_{\text{res}} \in [0, 1]$
$$\eta_{\text{cmd}} = \operatorname{clamp}\!\Big(0.42\,h_{\text{end}} + 0.58\,h_{\min} - 0.12\,\Delta m_{\text{spent}} - 0.09\,c_{\text{flask}} - 0.16\,\min\!\big(1, \tfrac{D_{\text{taken,cmd}}}{1.5 H_{C,\max}}\big),\ 0,\ 1\Big)$$
$$\eta_{\text{squad}} = \left(\frac{N_{\text{alive}}}{N_0}\right)^{p(K)}\!\big(0.35 + 0.65\,\bar{h}_{\text{alive}}\big), \qquad p(K) = 1 + \min\!\left(1,\, \frac{K}{4}\right)$$
$$\eta_{\text{res}, r} = (0.52)^{\mathbb{I}_{\text{lastStand}}}\cdot\Big[\lambda_{\text{solo}}(K, \text{stance})\,\eta_{\text{cmd}} + \big(1 - \lambda_{\text{solo}}(K, \text{stance})\big)\,\eta_{\text{squad}}\Big]$$

### 3.4 Scalar Error-State Kalman Posterior ($\mu_r, P_r$)
$$S_{\text{obs}, r} = 100 + 68\,z_{\text{spd}, r} + 56\,(\eta_{\text{res}, r} - 0.62) + 46\,(z_{\text{spd}, r})_+\,(\eta_{\text{res}, r} - 0.68)_+, \qquad y_r = S_{\text{obs}, r} - S_{\text{prior}}(r)$$
$$\mu_{r|r-1} = 0.90\,\mu_{r-1}, \quad P_{r|r-1} = 0.81\,P_{r-1} + 64 + 36\,N_{\text{omgSwaps}, r}, \quad K_r = \frac{P_{r|r-1}}{P_{r|r-1} + R_\tau}$$
$$\mu_r = \mu_{r|r-1} + K_r(y_r - \mu_{r|r-1}), \quad P_r = (1 - K_r)P_{r|r-1}, \quad S_{\text{threat}}(r) = \operatorname{clamp}\!\big(S_{\text{prior}}(r) + \mu_{r-1},\ 50,\ 420\big)$$

### 3.5 Capped Water-Filling Defense Curves & `100%` Spillover into `E_void`
For excess threat $u = (S_{\text{threat}} - 108)_+$, KKT capped water-filling allocates $(b_{\text{phys}}^*, b_{\text{mag}}^*, b_{\text{stat}}^*)$ subject to channel caps $\mathbf{c}^{\text{elite}} = (30, 30, 18)$ and $\mathbf{c}^{\text{sov}} = (42, 42, 26)$ modulated by observed player damage shares $(\pi_{\text{phys}}, \pi_{\text{mag}}, \pi_{\text{pure}})$:
- **Bonus Armor**: Strictly capped at **`+26` (Elites)** and **`+32` (Sovereign)**.
- **Bonus Magic Resistance**: Strictly capped at **`+45%` modifier (`<= 59%` total MR on Elites; `<= +12%` with `ARCANE_DAMPEN`)** and **`+43%` modifier (`65.8% <= 66%` total MR on Sovereign)**.
- **Status Resistance**: Strictly capped at **`<= 35%` (Elites)** and **`18%..40%` (Sovereign)**.
- **Generic Flat `INCOMING_DAMAGE_PERCENTAGE`**: **`0%` (Strictly Banned from Scaling)**.
- **Exact Spillover Conservation**:
  $$S_{\text{spill}} = u - \big(b_{\text{phys}}^* + b_{\text{mag}}^* + b_{\text{stat}}^*\big) \implies \frac{d S_{\text{spill}}}{d u} \equiv 1.00 \text{ above defense saturation!}$$
  $E_{\text{void}} = \lambda_{\text{rank}}\,S_{\text{spill}}$ (`1.00` Sovereign, `0.68` Trial/Anomaly Captain, `0.50` Elite Captain) unlocks and upgrades up to **4 Creature-Safe Passive & Active Counter-Skills** (`P1, A1, P2, A2`) from the `18`-skill `pak01_dir.vpk`-verified pool across Phases I, II, and III!

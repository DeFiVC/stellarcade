# squad-rewards

## Public Methods

### `init`
```rust
pub fn init(env: Env, admin: Address)
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |
| `admin` | `Address` |

### `fund_pool`
```rust
pub fn fund_pool(env: Env, admin: Address, amount: i128)
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |
| `admin` | `Address` |
| `amount` | `i128` |

### `register_members`
```rust
pub fn register_members(env: Env, admin: Address, payouts: Vec<MemberPayout>)
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |
| `admin` | `Address` |
| `payouts` | `Vec<MemberPayout>` |

### `claim`
Marks the caller's own member record as claimed. Flipping this record alone is not proof that any token transfer happened.

```rust
pub fn claim(env: Env, caller: Address, member_index: u32) -> Result<(), Error>
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |
| `caller` | `Address` |
| `member_index` | `u32` |

#### Return Type

`Result<(), Error>`

### `team_payout_coverage`
```rust
pub fn team_payout_coverage(env: Env) -> TeamPayoutCoverage
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |

#### Return Type

`TeamPayoutCoverage`

### `claim_readiness`
```rust
pub fn claim_readiness(env: Env) -> ClaimReadiness
```

#### Parameters

| Name | Type |
|------|------|
| `env` | `Env` |

#### Return Type

`ClaimReadiness`


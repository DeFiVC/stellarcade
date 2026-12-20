extern crate std;

use soroban_sdk::{testutils::Address as _, vec, Address, Env};

use crate::{Error, MemberPayout, SquadRewards, SquadRewardsClient};

fn setup() -> (
    Env,
    Address,
    soroban_sdk::Address,
    SquadRewardsClient<'static>,
) {
    let env = Env::default();
    let admin = Address::generate(&env);
    let id = env.register(SquadRewards, ());
    let client = SquadRewardsClient::new(&env, &id);
    env.mock_all_auths();
    client.init(&admin);
    (env, admin, id, client)
}

#[test]
fn team_payout_coverage_success_path() {
    let (env, admin, _id, client) = setup();
    let member0 = Address::generate(&env);
    let payouts = vec![
        &env,
        MemberPayout {
            member_index: 0,
            member: member0.clone(),
            amount: 100,
            claimed: false,
        },
        MemberPayout {
            member_index: 1,
            member: Address::generate(&env),
            amount: 200,
            claimed: false,
        },
    ];
    client.fund_pool(&admin, &300);
    client.register_members(&admin, &payouts);
    client.claim(&member0, &0);

    let coverage = client.team_payout_coverage();
    assert_eq!(coverage.total_members, 2);
    assert_eq!(coverage.claimed_count, 1);
    assert_eq!(coverage.unclaimed_count, 1);
    assert_eq!(coverage.total_amount, 300);
    assert_eq!(coverage.claimed_amount, 100);
}

#[test]
fn claim_readiness_empty_state() {
    let (_env, _admin, _id, client) = setup();
    let readiness = client.claim_readiness();
    assert!(!readiness.is_ready);
    assert_eq!(readiness.members_registered, 0);
    assert!(!readiness.pool_funded);
}

#[test]
fn claim_readiness_with_members_and_pool() {
    let (env, admin, _id, client) = setup();
    let payouts = vec![
        &env,
        MemberPayout {
            member_index: 0,
            member: Address::generate(&env),
            amount: 500,
            claimed: false,
        },
    ];
    client.fund_pool(&admin, &500);
    client.register_members(&admin, &payouts);

    let readiness = client.claim_readiness();
    assert!(readiness.is_ready);
    assert_eq!(readiness.members_registered, 1);
    assert!(readiness.pool_funded);
    assert_eq!(readiness.total_pool, 500);
}

// Regression for #1742: only the bound member principal may consume a claim
// marker; unauthorized, duplicate and unknown claims leave records unchanged.
#[test]
fn claim_requires_bound_member_and_rejects_duplicates() {
    let (env, admin, _id, client) = setup();
    let member0 = Address::generate(&env);
    let member1 = Address::generate(&env);
    let intruder = Address::generate(&env);
    let payouts = vec![
        &env,
        MemberPayout {
            member_index: 0,
            member: member0.clone(),
            amount: 100,
            claimed: false,
        },
        MemberPayout {
            member_index: 1,
            member: member1.clone(),
            amount: 200,
            claimed: false,
        },
    ];
    client.fund_pool(&admin, &300);
    client.register_members(&admin, &payouts);

    let denied = client.try_claim(&intruder, &0);
    assert_eq!(denied, Err(Ok(Error::NotAuthorized)));
    let untouched = client.team_payout_coverage();
    assert_eq!(untouched.claimed_count, 0);
    assert_eq!(untouched.claimed_amount, 0);

    client.claim(&member0, &0);
    let after = client.team_payout_coverage();
    assert_eq!(after.claimed_count, 1);
    assert_eq!(after.claimed_amount, 100);
    assert_eq!(after.unclaimed_count, 1);

    let duplicate = client.try_claim(&member0, &0);
    assert_eq!(duplicate, Err(Ok(Error::AlreadyClaimed)));
    let unknown = client.try_claim(&member1, &99);
    assert_eq!(unknown, Err(Ok(Error::MemberNotFound)));

    let final_coverage = client.team_payout_coverage();
    assert_eq!(final_coverage.claimed_count, 1);
    assert_eq!(final_coverage.claimed_amount, 100);
    assert_eq!(final_coverage.total_members, 2);
}

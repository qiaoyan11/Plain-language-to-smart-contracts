// Example only: files starting with "_" are ignored. Copy the shape, write your own tests from the
// clauses of the final agreements, and keep them away from anyone who tunes Agent 2.
module.exports = [
  {
    id: 'example-pays-provider-exact-amount',
    priority: 'critical', // critical (who gets paid, how much, how often), condition (order, review), reporting
    clause: 'Payment terms: each milestone pays the provider its stated amount once',
    async run(t) {
      const escrow = await t.deploy();
      await t.send(escrow.deposit({ value: t.total }));
      const before = await t.balance(await t.provider.getAddress());
      await t.send(t.as(escrow, t.client).acceptMilestone(1));
      t.assert.equal(await t.balance(await t.provider.getAddress()) - before, t.amounts[0]);
    },
  },
  {
    id: 'example-stranger-cannot-approve',
    priority: 'critical',
    async run(t) {
      const escrow = await t.deploy();
      await t.send(escrow.deposit({ value: t.total }));
      await t.expectReject(() => t.as(escrow, t.stranger).acceptMilestone(1));
    },
  },
  {
    id: 'example-review-claim-waits',
    priority: 'condition',
    appliesTo: ({ spec }) => Boolean(spec.reviewPeriodSeconds), // only for agreements with a review period
    async run(t) {
      const escrow = await t.deploy();
      await t.send(escrow.deposit({ value: t.total }));
      await t.send(t.as(escrow, t.provider).submitDelivery(1));
      await t.expectReject(() => t.as(escrow, t.provider).claimMilestone(1));
      await t.increaseTime(t.spec.reviewPeriodSeconds);
      await t.send(t.as(escrow, t.provider).claimMilestone(1));
    },
  },
];

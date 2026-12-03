// Scoring tests every agreement shares: the payment rules of a milestone escrow, checked against
// the confirmed rules (t.spec) of the agreement being scored. Written from the escrow interface
// (contracts/IMilestoneEscrow.sol, IMilestoneReviewEscrow.sol), not from any generated contract.
const n = t => t.amounts.length;
const funded = async t => { const e = await t.deploy(); await t.send(e.deposit({ value: t.total })); return e; };
const address = signer => signer.getAddress();
const review = ({ spec }) => Boolean(spec.reviewPeriodSeconds);

module.exports = [
  {
    id: 'deposit-is-the-exact-total-once',
    priority: 'critical',
    clause: 'The client deposits the agreed total, exactly once',
    async run(t) {
      const e = await t.deploy();
      await t.expectReject(() => e.deposit({ value: t.total - 1n }), 'accepted less than the total');
      await t.expectReject(() => e.deposit({ value: t.total + 1n }), 'accepted more than the total');
      await t.send(e.deposit({ value: t.total }));
      t.assert.equal(await e.funded(), true);
      await t.expectReject(() => e.deposit({ value: t.total }), 'accepted a second deposit');
    },
  },
  {
    id: 'only-the-client-deposits',
    priority: 'critical',
    async run(t) {
      const e = await t.deploy();
      await t.expectReject(() => t.as(e, t.provider).deposit({ value: t.total }), 'the provider could deposit');
      await t.expectReject(() => t.as(e, t.stranger).deposit({ value: t.total }), 'a stranger could deposit');
    },
  },
  {
    id: 'each-milestone-pays-the-provider-its-amount',
    priority: 'critical',
    clause: 'Each approved milestone pays the provider its agreed amount, and nothing is left over',
    async run(t) {
      const e = await funded(t), provider = await address(t.provider);
      for (let id = 1; id <= n(t); id++) {
        const before = await t.balance(provider);
        await t.send(t.as(e, t.client).acceptMilestone(id));
        t.assert.equal(await t.balance(provider) - before, t.amounts[id - 1], `milestone ${id} paid the wrong amount`);
      }
      t.assert.equal(await t.balance(await e.getAddress()), 0n, 'money is left in the contract after the last milestone');
    },
  },
  {
    id: 'only-the-client-approves',
    priority: 'critical',
    async run(t) {
      const e = await funded(t);
      await t.expectReject(() => t.as(e, t.provider).acceptMilestone(1), 'the provider approved its own milestone');
      await t.expectReject(() => t.as(e, t.stranger).acceptMilestone(1), 'a stranger approved a milestone');
    },
  },
  {
    id: 'nothing-is-paid-before-the-deposit',
    priority: 'critical',
    async run(t) {
      const e = await t.deploy();
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(1), 'paid a milestone with no deposit');
      // Even with ether that arrived some other way, only the deposit makes the contract funded.
      await t.setBalance(await e.getAddress(), t.total);
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(1), 'paid a milestone from ether that was not deposited');
    },
  },
  {
    id: 'a-milestone-is-paid-once',
    priority: 'critical',
    async run(t) {
      const e = await funded(t);
      await t.send(t.as(e, t.client).acceptMilestone(1));
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(1), 'paid milestone 1 twice');
    },
  },
  {
    id: 'milestones-are-paid-in-order',
    priority: 'condition',
    appliesTo: ({ spec }) => spec.milestones.length > 1,
    async run(t) {
      const e = await funded(t);
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(2), 'paid milestone 2 before milestone 1');
    },
  },
  {
    id: 'no-milestone-outside-the-schedule',
    priority: 'condition',
    async run(t) {
      const e = await funded(t);
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(0), 'accepted milestone 0');
      for (let id = 1; id <= n(t); id++) await t.send(t.as(e, t.client).acceptMilestone(id));
      await t.expectReject(() => t.as(e, t.client).acceptMilestone(n(t) + 1), 'accepted a milestone after the last one');
    },
  },
  {
    id: 'reports-the-agreed-rules',
    priority: 'reporting',
    async run(t) {
      const e = await t.deploy();
      t.assert.equal(await e.client(), await address(t.client));
      t.assert.equal(await e.provider(), await address(t.provider));
      t.assert.equal(await e.totalAmount(), t.total);
      t.assert.equal(await e.milestoneCount(), BigInt(n(t)));
      for (let id = 1; id <= n(t); id++) t.assert.equal(await e.milestoneAmount(id), t.amounts[id - 1], `milestone ${id} amount`);
      await t.send(e.deposit({ value: t.total }));
      t.assert.equal(await e.isPaid(1), false);
      await t.send(t.as(e, t.client).acceptMilestone(1));
      t.assert.equal(await e.isPaid(1), true);
    },
  },
  {
    id: 'review-period-and-change-limit-are-the-agreed-ones',
    priority: 'condition',
    appliesTo: review,
    async run(t) {
      const e = await t.deploy();
      t.assert.equal(await e.reviewPeriod(), BigInt(t.spec.reviewPeriodSeconds));
      t.assert.equal(await e.changeRequestLimit(), BigInt(t.spec.changeRequestLimit ?? 0));
    },
  },
  {
    id: 'a-delivery-is-paid-only-after-the-review-period',
    priority: 'critical',
    clause: 'Silence for the whole review period releases the payment, not before',
    appliesTo: review,
    async run(t) {
      const e = await funded(t);
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.increaseTime(t.spec.reviewPeriodSeconds - 120);
      await t.expectReject(() => t.as(e, t.provider).claimMilestone(1), 'claimed before the review period ended');
      await t.increaseTime(180);
      const before = await t.balance(await e.getAddress());
      await t.send(t.as(e, t.provider).claimMilestone(1));
      t.assert.equal(before - await t.balance(await e.getAddress()), t.amounts[0], 'the claim paid the wrong amount');
      await t.expectReject(() => t.as(e, t.provider).claimMilestone(1), 'claimed the same milestone twice');
    },
  },
  {
    id: 'only-the-provider-delivers-and-claims',
    priority: 'critical',
    appliesTo: review,
    async run(t) {
      const e = await funded(t);
      await t.expectReject(() => t.as(e, t.stranger).submitDelivery(1), 'a stranger submitted a delivery');
      await t.expectReject(() => t.as(e, t.client).submitDelivery(1), 'the client submitted a delivery');
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.increaseTime(t.spec.reviewPeriodSeconds + 60);
      await t.expectReject(() => t.as(e, t.client).claimMilestone(1), 'the client claimed the provider payment');
      await t.expectReject(() => t.as(e, t.stranger).claimMilestone(1), 'a stranger claimed the payment');
    },
  },
  {
    id: 'a-change-request-restarts-the-review',
    priority: 'condition',
    appliesTo: review,
    async run(t) {
      const e = await funded(t), period = t.spec.reviewPeriodSeconds;
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.expectReject(() => t.as(e, t.provider).requestChanges(1), 'the provider requested changes');
      await t.send(t.as(e, t.client).requestChanges(1));
      await t.increaseTime(period + 60);
      await t.expectReject(() => t.as(e, t.provider).claimMilestone(1), 'claimed a delivery the client asked to change');
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.increaseTime(period + 60);
      await t.send(t.as(e, t.provider).claimMilestone(1));
    },
  },
  {
    id: 'no-change-request-after-the-review-ends',
    priority: 'condition',
    appliesTo: review,
    async run(t) {
      const e = await funded(t);
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.increaseTime(t.spec.reviewPeriodSeconds + 60);
      await t.expectReject(() => t.as(e, t.client).requestChanges(1), 'changes were requested after the review ended');
    },
  },
  {
    id: 'change-requests-stop-at-the-limit',
    priority: 'condition',
    appliesTo: ({ spec }) => Boolean(spec.reviewPeriodSeconds && spec.changeRequestLimit),
    async run(t) {
      const e = await funded(t);
      for (let i = 0; i < t.spec.changeRequestLimit; i++) {
        await t.send(t.as(e, t.provider).submitDelivery(1));
        await t.send(t.as(e, t.client).requestChanges(1));
      }
      await t.send(t.as(e, t.provider).submitDelivery(1));
      await t.expectReject(() => t.as(e, t.client).requestChanges(1), 'a change request beyond the limit was accepted');
    },
  },
];

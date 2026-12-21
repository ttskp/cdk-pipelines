import { App, Stack } from 'aws-cdk-lib';
import { DeploymentTarget, DeploymentTargetsSource } from '../../src';

const A: DeploymentTarget = { account: '111111111111', region: 'eu-central-1' };
const B: DeploymentTarget = { account: '111111111111', region: 'eu-west-1' };
const C: DeploymentTarget = { account: '222222222222', region: 'us-east-1' };

function scopeWithSsm(name: string, value: string) {
  const app = new App();
  const stack = new Stack(app, 'stack', { env: { account: '999999999999', region: 'eu-west-1' } });
  const key = `ssm:account=999999999999:parameterName=${name}:region=eu-west-1`;
  stack.node.setContext(key, value);
  return stack;
}

describe('DeploymentTargetsSource', () => {
  const scope = scopeWithSsm('/targets', JSON.stringify([A, C]));

  test('staticValue returns the targets', () => {
    expect(DeploymentTargetsSource.staticValue([A, B]).provide(scope)).toEqual([A, B]);
  });

  test('ssmParameter resolves the targets from the parameter', () => {
    expect(DeploymentTargetsSource.ssmParameter('/targets').provide(scope)).toEqual([A, C]);
  });

  test('ssmParameter resolves to no targets before the lookup has run', () => {
    const empty = new Stack(new App(), 'empty', { env: { account: '999999999999', region: 'eu-west-1' } });
    expect(DeploymentTargetsSource.ssmParameter('/targets').provide(empty)).toEqual([]);
  });

  test('with adds targets', () => {
    expect(DeploymentTargetsSource.ssmParameter('/targets').with([B]).provide(scope)).toEqual([A, C, B]);
  });

  test('with replaces a target with the same account and region instead of duplicating it', () => {
    const renamed = { ...A, name: 'renamed' };
    expect(DeploymentTargetsSource.ssmParameter('/targets').with([renamed]).provide(scope)).toEqual([renamed, C]);
  });

  test('without removes targets by account and region', () => {
    expect(DeploymentTargetsSource.ssmParameter('/targets').without([C]).provide(scope)).toEqual([A]);
  });

  test('without removes all regions of an account', () => {
    expect(DeploymentTargetsSource.staticValue([A, B, C]).without([{ account: A.account }]).provide(scope)).toEqual([C]);
  });

  test('without removes a region in all accounts', () => {
    const d = { account: '222222222222', region: 'eu-west-1' };
    expect(DeploymentTargetsSource.staticValue([A, B, C, d]).without([{ region: 'eu-west-1' }]).provide(scope)).toEqual([A, C]);
  });

  test('without combines several filters', () => {
    expect(DeploymentTargetsSource.staticValue([A, B, C]).without([{ account: C.account }, { region: B.region }]).provide(scope))
      .toEqual([A]);
  });

  test('without rejects an empty filter', () => {
    expect(() => DeploymentTargetsSource.staticValue([A]).without([{}])).toThrow(/at least one of/);
  });

  test('without ignores targets that are not present', () => {
    expect(DeploymentTargetsSource.ssmParameter('/targets').without([B]).provide(scope)).toEqual([A, C]);
  });

  test('with and without can be chained and do not mutate the original provider', () => {
    const base = DeploymentTargetsSource.ssmParameter('/targets');
    const adjusted = base.with([B]).without([C]);
    expect(adjusted.provide(scope)).toEqual([A, B]);
    expect(base.provide(scope)).toEqual([A, C]);
  });

  test('without wins over earlier with, with wins over earlier without', () => {
    const base = DeploymentTargetsSource.staticValue([A]);
    expect(base.with([B]).without([B]).provide(scope)).toEqual([A]);
    expect(base.without([A]).with([A]).provide(scope)).toEqual([A]);
  });

  describe('with filters', () => {
    const T1 = { account: '111111111111', region: 'eu-central-1' };
    const T2 = { account: '111111111111', region: 'eu-west-1' };
    const T3 = { account: '111111111111', region: 'us-east-1' };
    const T4 = { account: '222222222222', region: 'eu-west-1' };
    const base = () => DeploymentTargetsSource.staticValue([T1, T2, T3, T4]);

    test('an account keeps only that account in every region', () => {
      expect(base().with([{ account: '111111111111' }]).provide(scope)).toEqual([T1, T2, T3]);
    });

    test('a region keeps only that region in every account', () => {
      expect(base().with([{ region: 'eu-west-1' }]).provide(scope)).toEqual([T2, T4]);
    });

    test('several filters keep targets matching any of them', () => {
      expect(base().with([{ account: '222222222222' }, { region: 'us-east-1' }]).provide(scope)).toEqual([T3, T4]);
    });

    test('filters never add targets', () => {
      expect(base().with([{ account: '333333333333' }]).provide(scope)).toEqual([]);
      expect(base().without([{ account: '111111111111' }]).with([{ account: '111111111111' }]).provide(scope)).toEqual([]);
    });

    test('complete targets given with a filter are added and not dropped by it', () => {
      const extra = { account: '333333333333', region: 'eu-west-1' };
      expect(base().with([{ account: '222222222222' }, extra]).provide(scope)).toEqual([T4, extra]);
    });

    test('a selection can be reduced and extended further', () => {
      const selection = base().with([{ account: '111111111111' }]).without([T3]);
      expect(selection.provide(scope)).toEqual([T1, T2]);
      expect(selection.with([T4]).provide(scope)).toEqual([T1, T2, T4]);
      expect(selection.with([{ region: 'eu-west-1' }]).provide(scope)).toEqual([T2]);
    });

    test('regionStartsWith keeps regions by prefix', () => {
      expect(base().with([{ regionStartsWith: 'eu-' }]).provide(scope)).toEqual([T1, T2, T4]);
      expect(base().with([{ regionStartsWith: 'eu-w' }]).provide(scope)).toEqual([T2, T4]);
    });

    test('without regionStartsWith removes regions by prefix', () => {
      expect(base().without([{ regionStartsWith: 'eu-' }]).provide(scope)).toEqual([T3]);
    });

    test('regionStartsWith combines with an exact account', () => {
      expect(base().with([{ account: '111111111111', regionStartsWith: 'eu' }]).provide(scope)).toEqual([T1, T2]);
      expect(base().without([{ account: '111111111111', regionStartsWith: 'eu' }]).provide(scope)).toEqual([T3, T4]);
    });

    test('a prefix filter with account and region is not treated as a complete target', () => {
      expect(base().with([{ account: '333333333333', regionStartsWith: 'eu' }]).provide(scope)).toEqual([]);
    });

    test('a prefix filter and a complete target in one call: the target is added even if it does not match', () => {
      const extra = { account: '333333333333', region: 'ap-south-1' };
      expect(base().with([{ regionStartsWith: 'us-' }, extra]).provide(scope)).toEqual([T3, extra]);
    });

    test('several prefix filters keep targets matching any of them', () => {
      expect(base().with([{ regionStartsWith: 'eu-c' }, { regionStartsWith: 'us-' }]).provide(scope)).toEqual([T1, T3]);
    });

    test('several prefix filters remove targets matching any of them', () => {
      expect(base().without([{ regionStartsWith: 'eu-c' }, { regionStartsWith: 'us-' }]).provide(scope)).toEqual([T2, T4]);
    });

    test('region and regionStartsWith on one filter must both match', () => {
      expect(base().with([{ region: 'eu-west-1', regionStartsWith: 'us-' }]).provide(scope)).toEqual([]);
      expect(base().with([{ region: 'eu-west-1', regionStartsWith: 'eu-' }]).provide(scope)).toEqual([T2, T4]);
    });

    test('a prefix that matches nothing keeps nothing with and removes nothing without', () => {
      expect(base().with([{ regionStartsWith: 'ap-' }]).provide(scope)).toEqual([]);
      expect(base().without([{ regionStartsWith: 'ap-' }]).provide(scope)).toEqual([T1, T2, T3, T4]);
    });

    test('a prefix longer than the region matches nothing', () => {
      expect(base().with([{ regionStartsWith: 'us-east-1-2-3' }]).provide(scope)).toEqual([]);
      expect(base().without([{ regionStartsWith: 'us-east-1-2-3' }]).provide(scope)).toEqual([T1, T2, T3, T4]);
    });

    test('an empty prefix is rejected instead of matching everything', () => {
      expect(() => base().with([{ regionStartsWith: '' }])).toThrow(/at least one of/);
      expect(() => base().without([{ regionStartsWith: '' }])).toThrow(/at least one of/);
    });

    test('an empty filter is rejected', () => {
      expect(() => base().with([{}])).toThrow(/at least one of/);
    });
  });
});

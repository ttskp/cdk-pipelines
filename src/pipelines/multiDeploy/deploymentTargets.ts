import { ContextProvider, Environment, Stack } from 'aws-cdk-lib';
import { ContextProvider as CXSchema } from 'aws-cdk-lib/cloud-assembly-schema';
import { Step } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';

export interface DeploymentTarget {
  readonly account: string;
  readonly region: string;
  readonly name?: string;
}

/**
 * Selects deployment targets by account and/or region.
 * A target matches if it satisfies every property that is set.
 */
export interface DeploymentTargetFilter {
  /** Matches targets in this account, in any region unless `region` is set too. */
  readonly account?: string;
  /** Matches targets in this region, in any account unless `account` is set too. */
  readonly region?: string;
  /** Matches targets whose region starts with this prefix, e.g. `eu-` for all European regions. */
  readonly regionStartsWith?: string;
}

export interface IDeploymentTargetsProvider {
  provide(scope: Construct): DeploymentTarget[];
}

export interface IStackFactory {
  create(scope: Construct, env: Environment): Stack;
}

export class NoopStackFactory implements IStackFactory {
  create(scope: Construct, env: Environment): Stack {
    return new Stack(scope, 'noop-stack', { env });
  }
}

export interface DeploymentStage {
  readonly name: string;
  readonly targets: IDeploymentTargetsProvider;
  readonly stackFactory?: IStackFactory;
  readonly requireManualApproval?: boolean;
  readonly pre?: Step[];
  readonly post?: Step[];
}

const keyOf = (t: DeploymentTarget) => `${t.account}/${t.region}`;

const isMatch = (f: DeploymentTargetFilter, t: DeploymentTarget) =>
  (f.account === undefined || f.account === t.account) &&
  (f.region === undefined || f.region === t.region) &&
  (f.regionStartsWith === undefined || t.region.startsWith(f.regionStartsWith));

/** A filter that sets exactly account and region (no prefix matching) is a complete target. */
const isCompleteTarget = (s: DeploymentTarget | DeploymentTargetFilter): s is DeploymentTarget =>
  !!s.account && !!s.region &&
  (s as DeploymentTargetFilter).regionStartsWith === undefined;

const assertFilters = (filters: DeploymentTargetFilter[]) => {
  if (filters.some((f) => !f.account && !f.region && !f.regionStartsWith)) {
    throw new Error('A deployment target filter needs at least one of account, region or regionStartsWith');
  }
};

/** Removes duplicates by account and region. The last one wins but keeps the position of the first. */
const uniqueByKey = (targets: DeploymentTarget[]) => [...new Map(targets.map((t) => [keyOf(t), t])).values()];

/**
 * Deployment targets provider with a fluent API to adjust the resolved targets.
 *
 * Targets are matched by account and region.
 */
export abstract class DeploymentTargetsProvider implements IDeploymentTargetsProvider {
  public abstract provide(scope: Construct): DeploymentTarget[];

  /**
   * Adds complete targets and restricts the selection with filters.
   *
   * A complete target (account and region) is added as is, even if the source does not list it.
   * It replaces an existing target with the same account and region instead of being duplicated.
   *
   * A filter with only an account keeps that account in every region,
   * one with only a region keeps that region in every account.
   * `regionStartsWith` matches regions by prefix instead,
   * and all properties set on one filter must match.
   * Everything else is dropped from the selection, so filters never add targets.
   * With several filters, a target is kept if it matches any of them.
   *
   * Filters are applied first, so complete targets given in the same call are never dropped by them.
   */
  public with(targets: Array<DeploymentTarget | DeploymentTargetFilter>): DeploymentTargetsProvider {
    const added = targets.filter(isCompleteTarget);
    const filters = targets.filter((t) => !isCompleteTarget(t));
    assertFilters(filters);

    return new DerivedProvider((scope) => {
      const current = this.provide(scope);
      const kept = filters.length > 0 ? current.filter((t) => filters.some((f) => isMatch(f, t))) : current;
      return uniqueByKey([...kept, ...added]);
    });
  }

  /**
   * Removes all targets matching any of the filters.
   * A filter with only an account removes that account in every region,
   * one with only a region removes that region in every account,
   * and one with both removes that single target.
   * `regionStartsWith` matches by prefix, and all properties set on one filter must match.
   * Filters that match nothing are ignored.
   */
  public without(filters: DeploymentTargetFilter[]): DeploymentTargetsProvider {
    assertFilters(filters);
    return new DerivedProvider((scope) => this.provide(scope).filter((t) => !filters.some((f) => isMatch(f, t))));
  }
}

class DerivedProvider extends DeploymentTargetsProvider {
  constructor(private readonly resolve: (scope: Construct) => DeploymentTarget[]) {
    super();
  }

  public provide(scope: Construct): DeploymentTarget[] {
    return this.resolve(scope);
  }
}

function ssmStringParameterLookupWithDefaultValue(scope: Construct, name: string, defaultValue: string): string {
  return ContextProvider.getValue(scope, {
    provider: CXSchema.SSM_PARAMETER_PROVIDER, props: { parameterName: name }, dummyValue: defaultValue,
  }).value;
}

export abstract class DeploymentTargetsSource {

  /** Targets defined in code. */
  public static staticValue(targets: DeploymentTarget[]): DeploymentTargetsProvider {
    return new DerivedProvider(() => targets);
  }

  /**
   * Targets read from an SSM parameter at synth time.
   * The value must be a JSON array of targets. Before the first context lookup has run, it resolves to no targets.
   */
  public static ssmParameter(name: string): DeploymentTargetsProvider {
    return new DerivedProvider((scope) =>
      JSON.parse(ssmStringParameterLookupWithDefaultValue(scope, name, '[]')) as DeploymentTarget[]);
  }
}

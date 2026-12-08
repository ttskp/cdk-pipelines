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
 * A target matches if it equals every property that is set.
 */
export interface DeploymentTargetFilter {
  /** Matches targets in this account, in any region unless `region` is set too. */
  readonly account?: string;
  /** Matches targets in this region, in any account unless `account` is set too. */
  readonly region?: string;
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

const isMatch = (filter: DeploymentTargetFilter, t: DeploymentTarget) =>
  (filter.account ?? t.account) === t.account && (filter.region ?? t.region) === t.region;

/**
 * Deployment targets provider with a fluent API to adjust the resolved targets.
 *
 * Targets are matched by account and region.
 */
export abstract class DeploymentTargetsProvider implements IDeploymentTargetsProvider {
  public abstract provide(scope: Construct): DeploymentTarget[];

  /**
   * Adds targets to the resolved ones.
   * A target with the same account and region as an existing one replaces it instead of being duplicated.
   */
  public with(targets: DeploymentTarget[]): DeploymentTargetsProvider {
    return new DerivedProvider((scope) => {
      const all = [...this.provide(scope), ...targets];
      return [...new Map(all.map((t) => [keyOf(t), t])).values()];
    });
  }

  /**
   * Removes all targets matching any of the filters.
   * A filter with only an account removes that account in every region,
   * one with only a region removes that region in every account,
   * and one with both removes that single target.
   * Filters that match nothing are ignored.
   */
  public without(filters: DeploymentTargetFilter[]): DeploymentTargetsProvider {
    if (filters.some((f) => !f.account && !f.region)) {
      throw new Error('A deployment target filter needs an account, a region, or both');
    }
    return new DerivedProvider((scope) =>
      this.provide(scope).filter((t) => !filters.some((f) => isMatch(f, t))));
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

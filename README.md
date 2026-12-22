# CDK Pipelines

CDK constructs for [AWS CodePipeline](https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.pipelines-readme.html) setups that deploy a CDK app across multiple stages, accounts and regions.

```sh
npm install @ttskp/cdk-pipelines
```

## Quick start

```ts
import { Stack } from 'aws-cdk-lib';
import { CodePipelineSource } from 'aws-cdk-lib/pipelines';
import {
  AdditionalTrigger,
  CleanupStacksMixin,
  DeploymentTargetsSource,
  MultiDeployCodePipeline,
  SynthProfiles,
} from '@ttskp/cdk-pipelines';

new MultiDeployCodePipeline(pipelineScope, 'MultiDeployCodePipeline', {
  synth: SynthProfiles.projenCdkApp(CodePipelineSource.gitHub('my-org/my-repo', 'main')),
  stackFactory: { create: (scope, env) => new MyAppStack(scope, 'my-app', { env }) },
  deploymentStages: [
    {
      name: 'dev',
      targets: DeploymentTargetsSource.staticValue([{ account: '111111111111', region: 'eu-west-1' }]),
    },
    {
      name: 'prod',
      targets: DeploymentTargetsSource.ssmParameter('/pipelines/stages/prod'),
      requireManualApproval: true,
    },
  ],
  mixins: [
    AdditionalTrigger.ssmParameterChange('/pipelines/stages/prod'),
    new CleanupStacksMixin(),
  ],
});
```

## `MultiDeployCodePipeline`

A [`CodePipeline`](https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.pipelines.CodePipeline.html) that deploys the same stack to many accounts and regions, one wave per deployment stage.

### Cross-region replication buckets and keys

Deploying to a region other than the pipeline's needs a bucket and key in that region. In a scenario where many pipelines live in one account you can reuse buckets and keys. Publish their identifier as SSM parameters and `crossRegionSupport` reads them for every foreign region of your deployment targets.

```ts
new MultiDeployCodePipeline(pipelineScope, 'MultiDeployCodePipeline', {
  crossRegionSupport: {
    bucketNameParameter: '/x-region-deployment-support/bucket-name',
    keyArnParameter: '/x-region-deployment-support/key-arn',
  },
  // ...
});
```

#### Prerequisites

* **Parameters:** plain `String` parameters in the pipeline's account, with the *same names in every foreign region*. They hold the bucket name and the full key ARN. No cross account parameter access available.
  * E.g. your pipelines lives in `eu-west-1`, `/x-region-deployment-support/bucket-name` in `eu-central-1` could expose the bucket to reuse for deploying to `eu-central-1`
* **Bucket and key:** the replication bucket and KMS key of each region, in the pipeline's account. CDK only imports them, so it cannot edit their policies. For deployments into other accounts, their resource policies must allow the CDK deploy role of each target account (`cdk-<qualifier>-deploy-role-<account>-<region>`), because that role reads the artifacts:
  * bucket: `s3:GetObject*`, `s3:GetBucket*`, `s3:List*`
  * key: `kms:Decrypt`, `kms:DescribeKey`
* **Naming principals:** To avoid listing every account, use `"*"` with conditions, for example `aws:PrincipalOrgID` together with `aws:PrincipalArn` `ArnLike` `arn:aws:iam::*:role/cdk-<qualifier>-deploy-role-*`.
* **Target accounts:** must be CDK bootstrapped, trusting the pipeline's account in a cross account scenario.

### Deployment stages

Each entry in `deploymentStages` becomes a wave named `Deploy-<name>`. A stage has:

| Property | Description |
| --- | --- |
| `name` | Stage name. |
| `targets` | Where to deploy, see [Deployment targets](#deployment-targets). |
| `stackFactory` | Creates the stack to deploy. |
| `requireManualApproval` | Adds a manual approval step before the wave. |
| `pre` / `post` | Extra steps before or after the wave. |

Stages whose targets resolve to an empty list are skipped.

### Deployment targets

`DeploymentTargetsSource` provides the list of `{ account, region, name? }` targets for a stage:

* `staticValue(targets)`: targets defined in code.
* `ssmParameter(name)`: targets read from an SSM parameter at synth time. The value must be a JSON array of targets. Before the first context lookup has run, it resolves to no targets.

Both return a `DeploymentTargetsProvider`, which can be adjusted with `with()` and `without()`:

Both take entries that set `account`, `region`, `regionStartsWith`, or a combination. An empty entry (`{}`) is rejected. If an entry sets several properties, a target must match all of them.

| Entry | `with(targets)` | `without(filters)` |
| --- | --- | --- |
| `{ account, region }` | adds that single target, even if the source doesn't list it. Replaces an existing one with the same account and region | removes that single target |
| `{ account }` | keeps only that account, in every region | removes that account in every region |
| `{ region }` | keeps only that region, in every account | removes that region in every account |
| `{ regionStartsWith }` | keeps only regions starting with that prefix, e.g. `eu-` for all European regions | removes all regions starting with that prefix |
| `{ account, regionStartsWith }` | keeps only that account in regions with that prefix | removes that account in regions with that prefix |

`with()` filters restrict the selection and never add targets, so a filter that matches nothing leaves it empty. With several filters in one call, a target is kept if it matches any of them. Complete targets in the same call are added after filtering and are never dropped by it. `without()` ignores filters that match nothing.

```ts
targets: DeploymentTargetsSource.ssmParameter(PROD_TARGETS_PARAMETER)
  .with([
    { account: '111111111111' },                         // keep only this account (in all regions)
    { account: '444444444444', region: 'eu-west-1' },    // and add this single target
  ])
  .without([
    { account: '111111111111', region: 'us-east-1' },    // a single target
    { account: '333333333333' },                         // an account in all regions
    { region: 'ap-southeast-2' },                        // a region in all accounts
  ]),
```

`regionStartsWith` selects regions by prefix, which avoids listing every region of a geography:

```ts
// only European regions (eu-west-1, eu-central-1, ...), in all accounts
targets: DeploymentTargetsSource.ssmParameter(PROD_TARGETS_PARAMETER)
  .with([{ regionStartsWith: 'eu-' }]),

// everything except the US regions, and except Frankfurt in one account
targets: DeploymentTargetsSource.ssmParameter(PROD_TARGETS_PARAMETER)
  .without([
    { regionStartsWith: 'us-' },
    { account: '222222222222', region: 'eu-central-1' },
  ]),

// a prefix combined with an account: this account, in Asia Pacific regions only
targets: DeploymentTargetsSource.ssmParameter(PROD_TARGETS_PARAMETER)
  .with([{ account: '111111111111', regionStartsWith: 'ap-' }]),
```

The prefix is matched literally, character by character. `eu` would also match `eusc-de-east-1` (the AWS European Sovereign Cloud), so include the dash (`eu-`) to match only the regular European regions.

Calls are applied in order and return a new provider, so they can be chained freely.

## Mixins

Mixins hook into pipeline creation through the `mixins` property. Extend `CodePipelineMixin` to write your own.

| Mixin | Description |
| --- | --- |
| `AdditionalTrigger.ssmParameterChange(...names)` | Starts the pipeline when one of the SSM parameters is created, updated or labeled. |
| `AdditionalTrigger.schedule(schedule)` | Starts the pipeline on an EventBridge schedule. |
| `CleanupStacksMixin(skipDeletion?, qualifier?)` | Deletes deployed stacks in target accounts when the pipeline stack no longer deploys them, e.g. a target was removed. Assumes the CDK deploy role for the given bootstrap `qualifier`. Set `skipDeletion` to keep stacks. `MultiDeployCodePipeline` only. |

## Synth profiles

Ready-made synth steps for projen-based CDK apps.

| Profile | For | Commands |
| --- | --- | --- |
| `SynthProfiles.projenCdkApp(input)` | Yarn Classic (1.x) | `yarn install --frozen-lockfile` (falls back to `yarn install`), `npx projen`, `npx cdk synth` |
| `SynthProfiles.projenCdkAppYarnBerry(input)` | Yarn Berry (2+) | `corepack enable`, `yarn install --immutable`, `yarn projen`, `yarn cdk synth` |

If the frozen install fails, `projenCdkApp` logs a warning and runs a plain `yarn install`, so the build may use versions that are not in your committed `yarn.lock`. `projenCdkAppYarnBerry` fails the build instead.

For Yarn Berry, pin the Yarn version in your app, with `packageManager` in `package.json` or `yarnPath` in `.yarnrc.yml`.

## API reference

See [API.md](API.md).

## License

Licensed under the [Apache License 2.0](LICENSE).

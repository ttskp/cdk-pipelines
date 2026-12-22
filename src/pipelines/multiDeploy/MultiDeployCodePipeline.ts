import { Stack, Stage, StageProps } from 'aws-cdk-lib';
import { HostKernel, LinuxArmBuildImage } from 'aws-cdk-lib/aws-codebuild';
import { Pipeline, PipelineType } from 'aws-cdk-lib/aws-codepipeline';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Bucket, IBucket } from 'aws-cdk-lib/aws-s3';
import { CodePipeline, CodePipelineProps, ManualApprovalStep, Step } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import { DeploymentStage, IStackFactory, NoopStackFactory } from './deploymentTargets';
import { SSMParameterReader } from './ssmParameterReader';
import { CodePipelineMixin } from '../../mixins';

/**
 * Cross-region support resources (replication bucket and key) published as SSM parameters in every deployment region.
 */
export interface CrossRegionSupportParameters {
  /** Name of the SSM parameter holding the replication bucket name. Must exist in every region. */
  readonly bucketNameParameter: string;
  /** Name of the SSM parameter holding the replication key ARN. Must exist in every region. */
  readonly keyArnParameter: string;
  /**
   * Regions to read the parameters from.
   * @default - all regions of the deployment targets except the region of the pipeline stack
   */
  readonly regions?: string[];
}

export interface MultiDeployCodePipelineProps extends CodePipelineProps {
  readonly deploymentStages: DeploymentStage[];
  readonly stackFactory?: IStackFactory;
  readonly mixins?: CodePipelineMixin[];
  readonly crossRegionReplicationBuckets?: { [region: string]: IBucket };
  /**
   * Resolves the replication buckets of other regions from SSM parameters,
   * so the project does not have to read them itself.
   * Regions already present in `crossRegionReplicationBuckets` are left untouched.
   * @default - none
   */
  readonly crossRegionSupport?: CrossRegionSupportParameters;
  readonly restartExecutionOnUpdate?: boolean;
}

function resolveCrossRegionBuckets(scope: Construct, props: MultiDeployCodePipelineProps) {
  const support = props.crossRegionSupport;
  if (!support) {
    return props.crossRegionReplicationBuckets;
  }

  const regions = support.regions ?? [...new Set(props.deploymentStages.flatMap(({ targets }) =>
    targets.provide(scope).map(({ region }) => region)))].filter((region) => region !== Stack.of(scope).region);

  const buckets: { [region: string]: IBucket } = { ...props.crossRegionReplicationBuckets };
  regions.filter((region) => !(region in buckets)).forEach((region) => {
    buckets[region] = Bucket.fromBucketAttributes(scope, `Bucket-${region}`, {
      bucketName: new SSMParameterReader(scope, `SSMBucketName-${region}`, {
        parameterName: support.bucketNameParameter,
        region,
      }).getParameterValue(),
      encryptionKey: Key.fromKeyArn(scope, `Key-${region}`, new SSMParameterReader(scope, `SSMKeyArn-${region}`, {
        parameterName: support.keyArnParameter,
        region,
      }).getParameterValue()),
    });
  });
  return buckets;
}

export class StackFactoryApplicationStage extends Stage {

  public readonly stack: Stack;

  constructor(scope: Construct, id: string, props: StageProps, stackFactory: IStackFactory) {
    super(scope, id, props);
    this.stack = stackFactory.create(this, props.env!);
  }
}

export class MultiDeployCodePipeline extends CodePipeline {

  public readonly stacks: Stack[];

  protected readonly mdcProps: MultiDeployCodePipelineProps;

  constructor(scope: Construct, id: string, props: MultiDeployCodePipelineProps) {

    const pipeline = new Pipeline(scope, 'Pipeline', {
      crossRegionReplicationBuckets: resolveCrossRegionBuckets(scope, props),
      crossAccountKeys: true,
      reuseCrossRegionSupportStacks: true,
      pipelineType: PipelineType.V2,
      ...( props.restartExecutionOnUpdate ? { restartExecutionOnUpdate: props.restartExecutionOnUpdate } : {}),
    });

    const { crossRegionReplicationBuckets, crossRegionSupport, ...rest } = props;
    const mdcProps: MultiDeployCodePipelineProps = {
      codePipeline: pipeline,
      ...rest,
      codeBuildDefaults: {
        ...props.codeBuildDefaults,
        buildEnvironment: {
          buildImage: LinuxArmBuildImage.AMAZON_LINUX_2023_STANDARD_4_0,
          hostKernel: HostKernel.LINUX_KERNEL_LATEST,
          ...props.codeBuildDefaults?.buildEnvironment,
        },
      },
    };

    super(scope, id, mdcProps);
    this.mdcProps = mdcProps;

    this.stacks = [];
  }

  protected doBuildPipeline(): void {

    this.mdcProps.deploymentStages.forEach(stage => {

      const targets = stage.targets.provide(this);

      if (!targets || targets.length == 0) {
        return;
      }

      const customPre = stage.pre ?? [];
      const pre: Step[] = [...customPre];

      if (stage.requireManualApproval) {
        // custom pre steps must explicitly gated by approval
        const approval = new ManualApprovalStep('Approve');
        customPre.forEach(step => step.addStepDependency(approval));
        pre.push(approval);
      }

      const wave = this.addWave(`Deploy-${stage.name}`, {
        pre,
        post: stage.post ?? [],
      });

      const factory = stage.stackFactory ? stage.stackFactory :
        (this.mdcProps.stackFactory ? this.mdcProps.stackFactory : new NoopStackFactory());

      targets.forEach(target => {

        const appStage = new StackFactoryApplicationStage(this, `${stage.name}-${target.name ?? `a${target.account}-${target.region}`}`, {
          env: {
            account: target.account,
            region: target.region,
          },
        }, factory);

        wave.addStage(appStage);
        this.stacks.push(appStage.stack);
      });
    });

    this.mdcProps.mixins?.forEach(mixin => {
      mixin.preDoBuildPipeline(this);
    });
    super.doBuildPipeline();
    this.mdcProps.mixins?.forEach(mixin => {
      mixin.postDoBuildPipeline(this);
    });
  }
}

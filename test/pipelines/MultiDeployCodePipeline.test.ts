import { App, DefaultStackSynthesizer, Environment, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { Key } from 'aws-cdk-lib/aws-kms';
import { Bucket, IBucket } from 'aws-cdk-lib/aws-s3';
import { CodePipelineSource, ShellStep } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import {
  CleanupStacksMixin,
  DeploymentTargetsSource,
  IStackFactory,
  MultiDeployCodePipeline,
  MultiDeployCodePipelineProps,
  SynthProfiles,
} from '../../src';

class EmptyStackFactory implements IStackFactory {
  create(scope: Construct, env: Environment): Stack {
    return new Stack(scope, 'app', { env });
  }
}

function importBucket(scope: Construct, region: string, name: string): IBucket {
  return Bucket.fromBucketAttributes(scope, `Explicit-${region}`, {
    bucketName: name,
    encryptionKey: Key.fromKeyArn(scope, `ExplicitKey-${region}`, `arn:aws:kms:${region}:222222222222:key/${name}`),
  });
}

function synth(
  overrides: Partial<MultiDeployCodePipelineProps> = {},
  replicationBuckets?: (scope: Construct) => { [region: string]: IBucket },
): Template {
  const app = new App();
  const stack = new Stack(app, 'pipeline', {
    env: { account: '111111111111', region: 'eu-west-1' },
    synthesizer: new DefaultStackSynthesizer({ qualifier: 'abcdef' }),
  });

  new MultiDeployCodePipeline(stack, 'MultiDeploy', {
    synth: SynthProfiles.projenCdkApp(CodePipelineSource.gitHub('ttskp/cdk-pipelines', 'main')),
    deploymentStages: [{
      name: 'dev',
      targets: DeploymentTargetsSource.ssmParameter('/pipelines/stages/dev'),
      stackFactory: new EmptyStackFactory(),
    }],
    ...(replicationBuckets ? { crossRegionReplicationBuckets: replicationBuckets(stack) } : {}),
    ...overrides,
  });

  return Template.fromStack(stack);
}

describe('MultiDeployCodePipeline', () => {
  test('creates a V2 pipeline', () => {
    synth().hasResourceProperties('AWS::CodePipeline::Pipeline', { PipelineType: 'V2' });
  });

  test('CodeBuild projects default to ARM Amazon Linux 2023', () => {
    const projects = synth().findResources('AWS::CodeBuild::Project');
    expect(Object.keys(projects).length).toBeGreaterThan(0);
    for (const project of Object.values<any>(projects)) {
      expect(project.Properties.Environment).toMatchObject({
        Type: 'ARM_CONTAINER',
        Image: 'aws/codebuild/amazonlinux-aarch64-standard:4.0',
      });
    }
  });

  test('user supplied buildEnvironment overrides the ARM default', () => {
    const { LinuxBuildImage } = jest.requireActual('aws-cdk-lib/aws-codebuild');
    const template = synth({
      codeBuildDefaults: { buildEnvironment: { buildImage: LinuxBuildImage.STANDARD_7_0 } },
    });
    template.hasResourceProperties('AWS::CodeBuild::Project', {
      Environment: Match.objectLike({ Type: 'LINUX_CONTAINER' }),
    });
  });

  test('CleanupStacksMixin lambda runs on nodejs24.x', () => {
    synth({ mixins: [new CleanupStacksMixin()] })
      .hasResourceProperties('AWS::Lambda::Function', { Runtime: 'nodejs24.x' });
  });
  describe('requireManualApproval', () => {
    const stage = (pre: ShellStep[], requireManualApproval = true) => [{
      name: 'qa',
      targets: DeploymentTargetsSource.staticValue([{ account: '222222222222', region: 'eu-west-1' }]),
      stackFactory: new EmptyStackFactory(),
      requireManualApproval,
      pre,
    }];

    function runOrders(template: Template): Record<string, number> {
      const [pipeline] = Object.values<any>(template.findResources('AWS::CodePipeline::Pipeline'));
      const wave = pipeline.Properties.Stages[pipeline.Properties.Stages.length - 1];
      return Object.fromEntries(wave.Actions.map((a: any) => [a.Name, a.RunOrder]));
    }

    test('custom pre steps run after the approval', () => {
      const orders = runOrders(synth({ deploymentStages: stage([new ShellStep('CustomPre', { commands: ['echo pre'] })]) }));
      expect(orders.Approve).toBeDefined();
      expect(orders.CustomPre).toBeGreaterThan(orders.Approve);
    });

    test('without requireManualApproval there is no approval', () => {
      const orders = runOrders(synth({
        deploymentStages: stage([new ShellStep('CustomPre', { commands: ['echo pre'] })], false),
      }));
      expect(orders.Approve).toBeUndefined();
      expect(orders.CustomPre).toBeDefined();
    });
  });

  describe('crossRegionSupport', () => {
    const crossRegionSupport = {
      bucketNameParameter: '/support/bucket-name',
      keyArnParameter: '/support/key-arn',
    };
    const targets = DeploymentTargetsSource.staticValue([
      { account: '222222222222', region: 'eu-west-1' },
      { account: '222222222222', region: 'eu-central-1' },
    ]);
    const deploymentStages = [{ name: 'dev', targets, stackFactory: new EmptyStackFactory() }];

    function readers(template: Template) {
      return Object.values<any>(template.findResources('Custom::AWS'))
        .map((r) => JSON.parse(r.Properties.Create['Fn::Join'] ? JSON.stringify(r.Properties.Create) : r.Properties.Create));
    }

    test('reads bucket and key of every foreign region from SSM', () => {
      const calls = JSON.stringify(readers(synth({ deploymentStages, crossRegionSupport })));
      expect(calls).toContain('/support/bucket-name');
      expect(calls).toContain('/support/key-arn');
      expect(calls).toContain('eu-central-1');
      expect(calls).not.toContain('"region":"eu-west-1"');
    });

    test('keeps the construct ids of a hand written reader setup', () => {
      const template = synth({ deploymentStages, crossRegionSupport });
      const ids = Object.keys(template.findResources('Custom::AWS'));
      expect(ids.some((id) => id.startsWith('SSMBucketNameeucentral1'))).toBe(true);
      expect(ids.some((id) => id.startsWith('SSMKeyArneucentral1'))).toBe(true);
    });

    describe('combined with crossRegionReplicationBuckets', () => {
      const explicit = (scope: Construct) => ({ 'eu-central-1': importBucket(scope, 'eu-central-1', 'explicit-bucket') });
      const twoRegions = [{
        name: 'dev',
        targets: DeploymentTargetsSource.staticValue([
          { account: '222222222222', region: 'eu-central-1' },
          { account: '222222222222', region: 'us-east-1' },
        ]),
        stackFactory: new EmptyStackFactory(),
      }];

      function artifactStores(template: Template): Record<string, string> {
        const [pipeline] = Object.values<any>(template.findResources('AWS::CodePipeline::Pipeline'));
        return Object.fromEntries(pipeline.Properties.ArtifactStores.map((s: any) =>
          [s.Region, JSON.stringify(s.ArtifactStore.Location)]));
      }

      test('a region already in crossRegionReplicationBuckets is not read from SSM', () => {
        const template = synth({ deploymentStages: twoRegions, crossRegionSupport }, explicit);
        const ids = Object.keys(template.findResources('Custom::AWS'));
        expect(ids.some((id) => id.includes('eucentral1'))).toBe(false);
        expect(artifactStores(template)['eu-central-1']).toContain('explicit-bucket');
      });

      test('the other regions are still read from SSM', () => {
        const template = synth({ deploymentStages: twoRegions, crossRegionSupport }, explicit);
        const ids = Object.keys(template.findResources('Custom::AWS'));
        expect(ids.some((id) => id.startsWith('SSMBucketNameuseast1'))).toBe(true);
        expect(ids.some((id) => id.startsWith('SSMKeyArnuseast1'))).toBe(true);
        expect(artifactStores(template)['us-east-1']).not.toContain('explicit-bucket');
      });

      test('explicit buckets alone create no reader', () => {
        const template = synth({ deploymentStages: twoRegions }, (scope) => ({
          ...explicit(scope),
          'us-east-1': importBucket(scope, 'us-east-1', 'explicit-bucket-2'),
        }));
        expect(Object.keys(template.findResources('Custom::AWS'))).toHaveLength(0);
      });
    });

    test('without crossRegionSupport no reader is created', () => {
      expect(Object.keys(synth({ deploymentStages }).findResources('Custom::AWS'))).toHaveLength(0);
    });
  });
});

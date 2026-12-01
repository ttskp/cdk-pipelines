import { App, DefaultStackSynthesizer, Environment, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { CodePipelineSource } from 'aws-cdk-lib/pipelines';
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

function synth(overrides: Partial<MultiDeployCodePipelineProps> = {}): Template {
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
});

import { App, DefaultStackSynthesizer, Environment, Stack, StackProps } from 'aws-cdk-lib';
import { Topic } from 'aws-cdk-lib/aws-sns';
import { CodePipelineSource } from 'aws-cdk-lib/pipelines';
import { Construct } from 'constructs';
import {
  AdditionalTrigger,
  CleanupStacksMixin,
  DeploymentTargetsSource,
  IStackFactory,
  MultiDeployCodePipeline,
  SynthProfiles
} from '../src';


// cdk --app "npx ts-node examples/multiDeploy.integ.ts" synth

const app = new App();

const stack = new Stack(app, 'tts-cdk-pipelines-multiDeploy-integ-test', {
  env: {
    account: '1234',
    region: 'eu-west-1',
  },
  synthesizer: new DefaultStackSynthesizer({
    qualifier: 'abcdef',
  })
});

const PROD = '/pipelines/stages/prod';

class AppStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    new Topic(this, 'Topic');
  }
}


new MultiDeployCodePipeline(stack, 'MultiDeployCodePipeline', {
  crossRegionSupport: {
    bucketNameParameter: '/x-region-deployment-support/bucket-name',
    keyArnParameter: '/x-region-deployment-support/key-arn',
  },

  synth: SynthProfiles.projenCdkApp(
    CodePipelineSource.gitHub('ttskp/cdk-pipelines', 'main')
  ),

  deploymentStages: [{
    name: 'dev',
    targets: DeploymentTargetsSource.staticValue([{ account: '444444444444', region: 'eu-west-1' }]),
    stackFactory: new (class implements IStackFactory {
      create(scope: Construct, env: Environment): Stack {
        return new AppStack(scope, 'test-multi-deploy', { env });
      }
    })(),
  }, {
    name: 'prod',
    requireManualApproval: true,
    targets: DeploymentTargetsSource.ssmParameter(PROD)
      .with([
        { account: '111111111111', region: 'eu-central-1' },
        { account: '111111111111', region: 'eu-west-1' },
      ])
      .without([
        { account: '222222222222', region: 'us-east-1' }, // a single target
        { account: '333333333333' },                      // an account in all regions
        { region: 'ap-southeast-2' },                     // a region in all accounts
      ]),
    stackFactory: new (class implements IStackFactory {
      create(scope: Construct, env: Environment): Stack {
        return new AppStack(scope, 'test-multi-deploy', { env });
      }
    })(),
  }],

  mixins: [
    AdditionalTrigger.ssmParameterChange(PROD),
    new CleanupStacksMixin(),
  ],

});

app.synth()

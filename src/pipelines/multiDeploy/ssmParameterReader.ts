import { Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam';
import { AwsCustomResource, AwsSdkCall } from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';

interface SSMParameterReaderProps {
  /** Name of the SSM parameter to read. */
  readonly parameterName: string;
  /** Region the parameter lives in. */
  readonly region: string;
}

/**
 * Reads an SSM parameter, possibly from another region, at deploy time.
 * The value is refreshed on every deployment.
 */
export class SSMParameterReader extends AwsCustomResource {
  constructor(scope: Construct, name: string, props: SSMParameterReaderProps) {
    const { parameterName, region } = props;

    const ssmAwsSdkCall: AwsSdkCall = {
      service: 'SSM',
      action: 'getParameter',
      parameters: {
        Name: parameterName,
      },
      region,
      // Update physical id to always fetch the latest version
      physicalResourceId: { id: Date.now().toString() },
    };

    super(scope, name, {
      installLatestAwsSdk: false,
      onUpdate: ssmAwsSdkCall,
      policy: {
        statements: [new PolicyStatement({
          resources: ['*'],
          actions: ['ssm:GetParameter'],
          effect: Effect.ALLOW,
        })],
      },
    });
  }

  /** The value of the parameter, resolved at deploy time. */
  public getParameterValue(): string {
    return this.getResponseField('Parameter.Value').toString();
  }
}

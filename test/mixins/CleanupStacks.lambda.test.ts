import { CloudFormationClient, DeleteStackCommand } from '@aws-sdk/client-cloudformation';
import { AssumeRoleCommand, STSClient } from '@aws-sdk/client-sts';
import {
  deleteCloudFormationStack,
  getDeploymentAccountCredentials,
  handler,
} from '../../src/mixins/functions/CleanupStacks.lambda';

jest.mock('@aws-sdk/client-sts');
jest.mock('@aws-sdk/client-cloudformation');

const stsSend = jest.fn();
const cfnSend = jest.fn();

const credentials = {
  AccessKeyId: 'AKIA',
  SecretAccessKey: 'secret',
  SessionToken: 'token',
};

const props = { stackName: 'MyStack', account: '123456789012', region: 'eu-central-1' };

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  (STSClient as jest.Mock).mockImplementation(() => ({ send: stsSend }));
  (CloudFormationClient as jest.Mock).mockImplementation(() => ({ send: cfnSend }));
  process.env.CDK_QUALIFIER = 'hnb659fds';
  delete process.env.SKIP_DELETION;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('getDeploymentAccountCredentials', () => {
  test('assumes the CDK deploy role of the target account', async () => {
    stsSend.mockResolvedValue({ Credentials: credentials });

    const result = await getDeploymentAccountCredentials(props.account, props.region);

    expect(result).toEqual(credentials);
    expect(STSClient).toHaveBeenCalledWith({ region: props.region });
    expect(AssumeRoleCommand).toHaveBeenCalledWith({
      RoleSessionName: 'CleanupStack',
      RoleArn: 'arn:aws:iam::123456789012:role/cdk-hnb659fds-deploy-role-123456789012-eu-central-1',
    });
  });

  test('throws when no credentials are returned', async () => {
    stsSend.mockResolvedValue({});

    await expect(getDeploymentAccountCredentials(props.account, props.region))
      .rejects.toThrow('Cannot assume cdk-hnb659fds-deploy-role');
  });
});

describe('deleteCloudFormationStack', () => {
  test('deletes the stack using the assumed credentials', async () => {
    cfnSend.mockResolvedValue({});

    await deleteCloudFormationStack(props.stackName, props.region, credentials);

    expect(CloudFormationClient).toHaveBeenCalledWith({
      region: props.region,
      credentials: { accessKeyId: 'AKIA', secretAccessKey: 'secret', sessionToken: 'token' },
    });
    expect(DeleteStackCommand).toHaveBeenCalledWith({ StackName: props.stackName });
    expect(cfnSend).toHaveBeenCalledTimes(1);
  });
});

describe('handler', () => {
  test('Create returns a physical id and deletes nothing', async () => {
    const result = await handler({ RequestType: 'Create', ResourceProperties: props });

    expect(result).toEqual({ PhysicalResourceId: 'CPS-123456789012-eu-central-1' });
    expect(stsSend).not.toHaveBeenCalled();
    expect(cfnSend).not.toHaveBeenCalled();
  });

  test('Update keeps the physical id and deletes nothing', async () => {
    const result = await handler({
      RequestType: 'Update',
      PhysicalResourceId: 'existing-id',
      ResourceProperties: props,
    });

    expect(result).toEqual({ PhysicalResourceId: 'existing-id' });
    expect(cfnSend).not.toHaveBeenCalled();
  });

  test('Delete assumes the role and deletes the stack', async () => {
    stsSend.mockResolvedValue({ Credentials: credentials });
    cfnSend.mockResolvedValue({});

    const result = await handler({
      RequestType: 'Delete',
      PhysicalResourceId: 'existing-id',
      ResourceProperties: props,
    });

    expect(result).toEqual({ PhysicalResourceId: 'existing-id' });
    expect(DeleteStackCommand).toHaveBeenCalledWith({ StackName: 'MyStack' });
    expect(cfnSend).toHaveBeenCalledTimes(1);
  });

  test('Delete is skipped when SKIP_DELETION is true', async () => {
    process.env.SKIP_DELETION = 'true';

    const result = await handler({
      RequestType: 'Delete',
      PhysicalResourceId: 'existing-id',
      ResourceProperties: props,
    });

    expect(result).toEqual({ PhysicalResourceId: 'existing-id' });
    expect(stsSend).not.toHaveBeenCalled();
    expect(cfnSend).not.toHaveBeenCalled();
  });

  test('Delete still runs when SKIP_DELETION is false', async () => {
    process.env.SKIP_DELETION = 'false';
    stsSend.mockResolvedValue({ Credentials: credentials });
    cfnSend.mockResolvedValue({});

    await handler({ RequestType: 'Delete', PhysicalResourceId: 'id', ResourceProperties: props });

    expect(cfnSend).toHaveBeenCalledTimes(1);
  });

  test('Delete fails when the role cannot be assumed', async () => {
    stsSend.mockResolvedValue({});

    await expect(handler({
      RequestType: 'Delete',
      PhysicalResourceId: 'id',
      ResourceProperties: props,
    })).rejects.toThrow('Cannot assume');
    expect(cfnSend).not.toHaveBeenCalled();
  });

  test('Delete propagates CloudFormation errors', async () => {
    stsSend.mockResolvedValue({ Credentials: credentials });
    cfnSend.mockRejectedValue(new Error('access denied'));

    await expect(handler({
      RequestType: 'Delete',
      PhysicalResourceId: 'id',
      ResourceProperties: props,
    })).rejects.toThrow('access denied');
  });

  test('rejects unknown request types', async () => {
    await expect(handler({ RequestType: 'Bogus' })).rejects.toThrow('Invalid request type: Bogus');
  });
});

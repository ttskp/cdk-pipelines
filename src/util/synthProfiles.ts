import { CodeBuildStep, IFileSetProducer } from 'aws-cdk-lib/pipelines';

export abstract class SynthCommands {

  public static readonly projenCdkApp: string[] = [
    'yarn install --frozen-lockfile || { echo "WARNING: frozen install failed, falling back to yarn install. Check that yarn.lock is committed and up to date."; yarn install; }',
    'npx projen',
    'npx cdk synth',
  ];

  public static readonly projenCdkAppYarnBerry: string[] = [
    'corepack enable',
    'yarn install --immutable',
    'yarn projen',
    'yarn cdk synth',
  ];

}

export abstract class SynthProfiles {

  public static projenCdkApp(input?: IFileSetProducer): IFileSetProducer {
    return new CodeBuildStep('Synth', {
      commands: SynthCommands.projenCdkApp,
      input: input,
    });
  }

  public static projenCdkAppYarnBerry(input?: IFileSetProducer): IFileSetProducer {
    return new CodeBuildStep('Synth', {
      commands: SynthCommands.projenCdkAppYarnBerry,
      input: input,
    });
  }

}
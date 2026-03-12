import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as efs from 'aws-cdk-lib/aws-efs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as codebuild from 'aws-cdk-lib/aws-codebuild';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { Construct } from 'constructs';

export class ClawStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // ─── Context / Parameters ───────────────────────────────────────────
    const anthropicModel = this.node.tryGetContext('anthropicModel')
      || 'us.anthropic.claude-sonnet-4-6-v1';

    // ─── Networking ─────────────────────────────────────────────────────
    const vpc = new ec2.Vpc(this, 'ClawVpc', {
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        { name: 'Public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'Private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
      ],
    });

    // ─── CloudWatch Log Group ───────────────────────────────────────────
    const logGroup = new logs.LogGroup(this, 'ClawLogGroup', {
      logGroupName: '/ecs/claudeclaw',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // ─── EFS for agents/ directory ──────────────────────────────────────
    const fileSystem = new efs.FileSystem(this, 'ClawEfs', {
      vpc,
      performanceMode: efs.PerformanceMode.GENERAL_PURPOSE,
      throughputMode: efs.ThroughputMode.BURSTING,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      encrypted: true,
      lifecyclePolicy: efs.LifecyclePolicy.AFTER_30_DAYS,
    });

    const efsAccessPoint = new efs.AccessPoint(this, 'ClawEfsAP', {
      fileSystem,
      path: '/agents',
      createAcl: { ownerGid: '1000', ownerUid: '1000', permissions: '755' },
      posixUser: { gid: '1000', uid: '1000' },
    });

    // ─── ECS Cluster ────────────────────────────────────────────────────
    const cluster = new ecs.Cluster(this, 'ClawCluster', {
      vpc,
      clusterName: 'claudeclaw-cluster',
    });

    // ─── IAM Task Role ──────────────────────────────────────────────────
    const taskRole = new iam.Role(this, 'ClawTaskRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      description: 'ECS Task Role for ClaudeClaw multi-agent system',
    });

    // Bedrock access for Claude Code
    taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'BedrockAccess',
      effect: iam.Effect.ALLOW,
      actions: [
        'bedrock:InvokeModel',
        'bedrock:InvokeModelWithResponseStream',
        'bedrock:ListInferenceProfiles',
      ],
      resources: [
        'arn:aws:bedrock:*:*:inference-profile/*',
        'arn:aws:bedrock:*:*:application-inference-profile/*',
        'arn:aws:bedrock:*:*:foundation-model/*',
      ],
    }));

    // EFS access
    taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'EfsAccess',
      effect: iam.Effect.ALLOW,
      actions: [
        'elasticfilesystem:ClientMount',
        'elasticfilesystem:ClientWrite',
        'elasticfilesystem:ClientRootAccess',
      ],
      resources: [fileSystem.fileSystemArn],
    }));

    // Scoped read-only access for ops-assistant agent (CloudWatch, ECS, S3 listing)
    taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'OpsReadOnly',
      effect: iam.Effect.ALLOW,
      actions: [
        'cloudwatch:GetMetricData',
        'cloudwatch:ListMetrics',
        'cloudwatch:DescribeAlarms',
        'logs:GetLogEvents',
        'logs:FilterLogEvents',
        'logs:DescribeLogGroups',
        'logs:DescribeLogStreams',
        'ecs:DescribeServices',
        'ecs:DescribeTasks',
        'ecs:ListTasks',
        'ecs:ListServices',
        's3:ListBucket',
        's3:GetObject',
      ],
      resources: ['*'],
    }));

    // Cross-account assume role (scoped to this account by default;
    // add specific target account IDs when cross-account is actually needed)
    taskRole.addToPolicy(new iam.PolicyStatement({
      sid: 'CrossAccountAssumeRole',
      effect: iam.Effect.ALLOW,
      actions: ['sts:AssumeRole'],
      resources: [`arn:aws:iam::${this.account}:role/ClaudeClawReadOnly`],
    }));

    // ─── Execution Role ─────────────────────────────────────────────────
    const executionRole = new iam.Role(this, 'ClawExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy'),
      ],
    });

    // Allow execution role to read SSM parameters for secrets
    executionRole.addToPolicy(new iam.PolicyStatement({
      sid: 'SsmAccess',
      effect: iam.Effect.ALLOW,
      actions: ['ssm:GetParameters', 'ssm:GetParameter'],
      resources: [`arn:aws:ssm:${this.region}:${this.account}:parameter/claudeclaw/*`],
    }));

    // ─── Fargate Task Definition ────────────────────────────────────────
    const taskDef = new ecs.FargateTaskDefinition(this, 'ClawTaskDef', {
      memoryLimitMiB: 8192,
      cpu: 4096,
      taskRole,
      executionRole,
    });

    // Add EFS volume
    taskDef.addVolume({
      name: 'agents',
      efsVolumeConfiguration: {
        fileSystemId: fileSystem.fileSystemId,
        transitEncryption: 'ENABLED',
        authorizationConfig: {
          accessPointId: efsAccessPoint.accessPointId,
          iam: 'ENABLED',
        },
      },
    });

    // ─── ECR Repository ─────────────────────────────────────────────────
    const repo = new ecr.Repository(this, 'ClawEcr', {
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      emptyOnDelete: true,
      lifecycleRules: [{ maxImageCount: 10 }],
    });

    // ─── S3 Source Bucket for CodeBuild ─────────────────────────────────
    const sourceBucket = new s3.Bucket(this, 'ClawSourceBucket', {
      bucketName: `claudeclaw-source-${this.account}`,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      lifecycleRules: [{ expiration: cdk.Duration.days(7) }],
    });

    // ─── CodeBuild ──────────────────────────────────────────────────────
    const buildProject = new codebuild.Project(this, 'ClawBuild', {
      projectName: 'claudeclaw-build',
      description: 'Build ClaudeClaw Docker image and push to ECR',
      source: codebuild.Source.s3({
        bucket: sourceBucket,
        path: 'source.zip',
      }),
      environment: {
        buildImage: codebuild.LinuxBuildImage.STANDARD_7_0,
        computeType: codebuild.ComputeType.MEDIUM,
        privileged: true,
      },
      environmentVariables: {
        AWS_ACCOUNT_ID: { value: this.account },
        AWS_DEFAULT_REGION: { value: this.region },
        ECR_REPO_URI: { value: repo.repositoryUri },
      },
      buildSpec: codebuild.BuildSpec.fromObject({
        version: '0.2',
        phases: {
          pre_build: {
            commands: [
              'echo Logging in to Amazon ECR...',
              'aws ecr get-login-password --region $AWS_DEFAULT_REGION | docker login --username AWS --password-stdin $AWS_ACCOUNT_ID.dkr.ecr.$AWS_DEFAULT_REGION.amazonaws.com',
              'export BUILD_TAG=build-$(date +%Y%m%d-%H%M%S)',
            ],
          },
          build: {
            commands: [
              'echo Building Docker image...',
              'docker build --platform linux/amd64 -t claudeclaw:latest .',
              'docker tag claudeclaw:latest $ECR_REPO_URI:latest',
              'docker tag claudeclaw:latest $ECR_REPO_URI:$BUILD_TAG',
            ],
          },
          post_build: {
            commands: [
              'echo Pushing Docker image to ECR...',
              'docker push $ECR_REPO_URI:latest',
              'docker push $ECR_REPO_URI:$BUILD_TAG',
              'echo Build completed on `date`',
            ],
          },
        },
      }),
      timeout: cdk.Duration.minutes(30),
    });

    repo.grantPullPush(buildProject);
    sourceBucket.grantRead(buildProject);

    // ─── Container ──────────────────────────────────────────────────────
    const container = taskDef.addContainer('claudeclaw', {
      image: ecs.ContainerImage.fromEcrRepository(repo, 'latest'),
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'claudeclaw',
      }),
      environment: {
        NODE_ENV: 'production',
        CLAUDE_CODE_USE_BEDROCK: '1',
        AWS_REGION: this.region,
        ANTHROPIC_MODEL: anthropicModel,
        CLAW_MODE: 'aws',
        DISABLE_AUTOUPDATER: '1',
      },
      secrets: {
        FEISHU_APP_ID: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'FeishuAppId', {
            parameterName: '/claudeclaw/feishu-app-id',
          }),
        ),
        FEISHU_APP_SECRET: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'FeishuAppSecret', {
            parameterName: '/claudeclaw/feishu-app-secret',
          }),
        ),
        SLACK_BOT_TOKEN: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'SlackBotToken', {
            parameterName: '/claudeclaw/slack-bot-token',
          }),
        ),
        SLACK_SIGNING_SECRET: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'SlackSigningSecret', {
            parameterName: '/claudeclaw/slack-signing-secret',
          }),
        ),
        TEAMS_APP_ID: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'TeamsAppId', {
            parameterName: '/claudeclaw/teams-app-id',
          }),
        ),
        TEAMS_APP_PASSWORD: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'TeamsAppPassword', {
            parameterName: '/claudeclaw/teams-app-password',
          }),
        ),
        ADMIN_API_KEY: ecs.Secret.fromSsmParameter(
          ssm.StringParameter.fromSecureStringParameterAttributes(this, 'AdminApiKey', {
            parameterName: '/claudeclaw/admin-api-key',
          }),
        ),
      },
      healthCheck: {
        command: ['CMD-SHELL', 'curl -f http://localhost:3978/health || exit 1'],
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        retries: 3,
        startPeriod: cdk.Duration.seconds(60),
      },
    });

    container.addPortMappings({
      containerPort: 3978,
      protocol: ecs.Protocol.TCP,
    });

    container.addMountPoints({
      sourceVolume: 'agents',
      containerPath: '/app/agents',
      readOnly: false,
    });

    // ─── ALB ────────────────────────────────────────────────────────────
    const alb = new elbv2.ApplicationLoadBalancer(this, 'ClawAlb', {
      vpc,
      internetFacing: true,
      loadBalancerName: 'claudeclaw-alb',
    });

    // ─── Fargate Service ────────────────────────────────────────────────
    const service = new ecs.FargateService(this, 'ClawService', {
      cluster,
      taskDefinition: taskDef,
      desiredCount: 1,
      assignPublicIp: false,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      enableExecuteCommand: true,
    });

    // ─── ALB Target Group & Listener ────────────────────────────────────
    const listener = alb.addListener('HttpListener', {
      port: 80,
      protocol: elbv2.ApplicationProtocol.HTTP,
    });

    listener.addTargets('ClawTarget', {
      port: 3978,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [service],
      healthCheck: {
        path: '/health',
        interval: cdk.Duration.seconds(30),
        timeout: cdk.Duration.seconds(5),
        healthyThresholdCount: 2,
        unhealthyThresholdCount: 3,
      },
    });

    // ─── Security ───────────────────────────────────────────────────────
    service.connections.allowFrom(alb, ec2.Port.tcp(3978), 'ALB to ECS');
    fileSystem.connections.allowDefaultPortFrom(service, 'ECS to EFS');

    // ─── Outputs ────────────────────────────────────────────────────────
    new cdk.CfnOutput(this, 'AlbDnsName', {
      value: alb.loadBalancerDnsName,
      description: 'ALB DNS name - configure as webhook URL base',
      exportName: 'ClaudeClawAlbDns',
    });

    new cdk.CfnOutput(this, 'WebhookUrls', {
      value: [
        `http://${alb.loadBalancerDnsName}/api/messages/feishu`,
        `http://${alb.loadBalancerDnsName}/api/messages/slack`,
        `http://${alb.loadBalancerDnsName}/api/messages/teams`,
      ].join('\n'),
      description: 'Webhook URLs for each platform',
    });

    new cdk.CfnOutput(this, 'TaskRoleArn', {
      value: taskRole.roleArn,
      description: 'ECS Task Role ARN',
    });

    new cdk.CfnOutput(this, 'ClusterName', {
      value: cluster.clusterName,
      description: 'ECS Cluster name',
    });

    new cdk.CfnOutput(this, 'LogGroupName', {
      value: logGroup.logGroupName,
      description: 'CloudWatch Log Group',
    });

    new cdk.CfnOutput(this, 'EfsFileSystemId', {
      value: fileSystem.fileSystemId,
      description: 'EFS File System ID for agents directory',
    });

    new cdk.CfnOutput(this, 'EcrRepoUri', {
      value: repo.repositoryUri,
      description: 'ECR Repository URI',
    });

    new cdk.CfnOutput(this, 'CodeBuildProjectName', {
      value: buildProject.projectName,
      description: 'CodeBuild project for building Docker image',
    });

    new cdk.CfnOutput(this, 'SourceBucketName', {
      value: sourceBucket.bucketName,
      description: 'S3 bucket for CodeBuild source uploads',
    });
  }
}

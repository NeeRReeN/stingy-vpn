import * as events from "aws-cdk-lib/aws-events";
import * as targets from "aws-cdk-lib/aws-events-targets";
import * as lambda from "aws-cdk-lib/aws-lambda";
import { Construct } from "constructs";

export interface EventsConstructProps {
  /** Lambda triggered on spot interruption warning */
  readonly recoveryFunction: lambda.IFunction;
  /** Lambda triggered when an instance enters the running state */
  readonly ddnsUpdaterFunction: lambda.IFunction;
}

/**
 * Events Construct for stingy-vpn
 * Wires EC2 events to the recovery and DDNS updater Lambdas
 */
export class EventsConstruct extends Construct {
  constructor(scope: Construct, id: string, props: EventsConstructProps) {
    super(scope, id);

    const spotInterruptionRule = new events.Rule(this, "SpotInterruptionRule", {
      ruleName: "stingy-vpn-spot-interruption",
      description: "Triggers on EC2 Spot Instance Interruption Warning",
      eventPattern: {
        source: ["aws.ec2"],
        detailType: ["EC2 Spot Instance Interruption Warning"],
        detail: {
          "instance-id": [{ exists: true }],
        },
      },
    });
    spotInterruptionRule.addTarget(
      new targets.LambdaFunction(props.recoveryFunction, {
        retryAttempts: 2,
      }),
    );

    const instanceRunningRule = new events.Rule(this, "InstanceRunningRule", {
      ruleName: "stingy-vpn-instance-running",
      description: "Triggers when EC2 instance enters running state",
      eventPattern: {
        source: ["aws.ec2"],
        detailType: ["EC2 Instance State-change Notification"],
        detail: {
          state: ["running"],
        },
      },
    });
    instanceRunningRule.addTarget(
      new targets.LambdaFunction(props.ddnsUpdaterFunction, {
        retryAttempts: 2,
      }),
    );
  }
}

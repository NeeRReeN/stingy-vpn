import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";

export interface ParameterStoreConstructProps {
  /** Parameter Store prefix */
  readonly parameterStorePrefix: string;
}

/**
 * Parameter Store Construct for stingy-vpn
 * Creates parameters whose values are managed outside of CDK
 */
export class ParameterStoreConstruct extends Construct {
  constructor(
    scope: Construct,
    id: string,
    props: ParameterStoreConstructProps,
  ) {
    super(scope, id);

    // Instance ID parameter (updated by Lambda)
    new ssm.StringParameter(this, "InstanceIdParam", {
      parameterName: `${props.parameterStorePrefix}/instance-id`,
      stringValue: "initial",
      description: "Current spot instance ID",
      tier: ssm.ParameterTier.STANDARD,
    });
  }
}

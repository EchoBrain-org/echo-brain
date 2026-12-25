import type { DecisionProcessorAdapter } from "../core/ports/adapters.js";
import type { AdmittedMeetingProcessingAdmissionV1 } from "../admitted-meeting-processing/meeting-processing-cycle-v1.js";
import type { AdmittedMeetingProcessingCommitmentsV1 } from "../admitted-meeting-processing/admitted-meeting-processing-commitments.js";

export interface DecisionProcessorBundleV1 {
  readonly processor_adapter_id: string;
  current_commitments(instance_id: string): AdmittedMeetingProcessingCommitmentsV1['processor'];
  /** Must prove the local configuration matches the admission before the bundle reads any private credential. */
  assert_admission_commitments(
    commitments: AdmittedMeetingProcessingCommitmentsV1,
  ): void;
  create_processor(
    admission: AdmittedMeetingProcessingAdmissionV1,
  ): DecisionProcessorAdapter;
}

import 'server-only';

export {
  updateStartupField,
  updateStartupRegister,
  startupRegisterPayload,
  missingRegisterFields,
  type StartupWritableField
} from './startups';
export { createActivity, updateActivityField } from './activities';
export {
  createAnnualWheelItem,
  createAnnualWheelSeries,
  updateAnnualWheelItemField,
  updateAnnualWheelItemFields,
  schemaDriftMessage,
  type AnnualWheelFieldChange,
  type AnnualWheelWritableField,
  type AnnualWheelWriteOptions
} from './annual-wheel';
export {
  createCompassModule,
  addCompassQuestion,
  updateCompassModuleField,
  type CompassModuleWritableField
} from './compass';
export { createWorkshop } from './workshops';
// Marknadsverktyget → Utvärdering (§ 47)
export {
  createSurvey,
  surveyPath,
  SURVEY_LINK_SOURCE,
  type CreateSurveyParams,
  type CreatedSurveyResult
} from './surveys';
// Utökad chatt-skrivyta (§ 33)
export { assignWorkshop, assignEducationDocument } from './assignments';
export { createTask, moveTask, TASK_KINDS } from './tasks';
export { createEvent, EVENT_TYPES } from './events';
// Eventchecklistans regler (§ 73)
export { upsertEventRule, deleteEventRule } from './event-rules';
export { createMissionDraft, MISSION_TYPES } from './missions';
export { addStartupKpi, addCapitalRound, createStartupNote, CAPITAL_TYPES } from './crm';
export { registerDeMinimisSupport, FORORDNINGAR } from './de-minimis';
export { scheduleAgent } from './schedules';
export { createOrgPost, updateOrgPostFields, type OrgPostChanges } from './org-posts';
// Upphandlingar & excellens-insatser (§ 39)
export {
  createProcurement,
  updateProcurementFields,
  createProcurementCalloff,
  updateProcurementCalloffFields,
  evaluateProcurementCalloff,
  upsertProcurementRule,
  deleteProcurementRule,
  attachProcurementDocument,
  deleteProcurementDocument,
  procurementPath,
  PROCUREMENT_WRITABLE_FIELDS,
  CALLOFF_WRITABLE_FIELDS,
  type ProcurementChanges,
  type CalloffChanges,
  type ProcurementWritableField,
  type CalloffWritableField
} from './procurements';
// Målstyrning & verksamhetsplan (§ 42)
export {
  createGoalPeriod,
  updateGoalPeriod,
  deleteGoalPeriod,
  setGoalPeriodStatus,
  createGoal,
  updateGoalField,
  updateGoalFields,
  deleteGoal,
  createGoalIndicator,
  updateGoalIndicator,
  deleteGoalIndicator,
  importGoals,
  recordGoalStatus,
  currentQuarter,
  goalsPath,
  type GoalWritableField,
  type ImportGoalsResult,
  type RecordGoalStatusInput,
  type RecordGoalStatusResult
} from './goals';
// Kontaktboken (§ 45)
export {
  createContact,
  updateContactFields,
  deleteContact,
  requestContactUse,
  decideContactRequest,
  withdrawContactRequest,
  importContacts,
  contactPath,
  CONTACT_WRITABLE_FIELDS,
  type ContactInput,
  type ContactChanges,
  type ContactWritableField,
  type ContactResult,
  type ContactRequestResult,
  type DecidedContactRequestResult,
  type ImportContactsOptions,
  type ImportContactsResult
} from './contacts';
export {
  createContactGroup,
  updateContactGroup,
  deleteContactGroup,
  changeContactGroupMembers,
  setContactGroups,
  contactGroupPath,
  CONTACT_GROUPS_MIGRATION_HINT,
  type ContactGroupResult,
  type GroupMembershipResult
} from './contact-groups';
// Stödcheckar & finansieringsprojekt (§ 46)
export {
  createFundingProject,
  updateFundingProjectFields,
  deleteFundingProject,
  createFundingWorkPackage,
  updateFundingWorkPackageFields,
  deleteFundingWorkPackage,
  fundingProjectPath
} from './funding';
export {
  createSupportCheckType,
  updateSupportCheckTypeFields,
  deleteSupportCheckType,
  createSupportCheckApplication,
  updateSupportCheckDraft,
  submitSupportCheckApplication,
  requestSupportCheckChanges,
  recordSupportCheckStatement,
  assessSupportCheckApplication,
  setSupportCheckFunding,
  decideSupportCheckApplication,
  markSupportCheckPaid,
  recordSupportCheckFinalReport,
  closeSupportCheckApplication,
  withdrawSupportCheckApplication,
  addSupportCheckComment,
  resolveSupportCheckComment,
  deleteSupportCheckDocument,
  upsertSupportCheckRule,
  deleteSupportCheckRule,
  supportCheckPath,
  CHECK_TYPE_WRITABLE_FIELDS,
  type CheckTypeChanges,
  type CheckTypeWritableField,
  type ApplicationDraftInput,
  type ApplicationResult,
  type AccessContext,
  type DecisionResult
} from './support-checks';
export {
  createEmailCampaign,
  updateEmailCampaign,
  deleteEmailCampaign,
  saveCampaignAsTemplate,
  previewCampaignRecipients,
  scheduleEmailCampaign,
  cancelEmailCampaignSchedule,
  sendEmailCampaignNow,
  sendEmailCampaignTest,
  addManualSuppression,
  deleteSuppression,
  importSuppressions,
  setNewsletterConsent,
  campaignPath,
  type CampaignWriteResult,
  type SuppressionImportResult
} from './email-campaigns';
// Studenter & talang (§ 54)
export {
  createTalentNeed,
  updateTalentNeed,
  setTalentNeedStatus,
  deleteTalentNeed,
  proposeStudentForNeed,
  setInterestStatus,
  setStudentProfileStatus,
  deleteStudentProfile,
  talentNeedPath,
  type TalentAccess,
  type TalentNeedResult,
  type InterestResult
} from './talent';
// SPARK – energimatchning (§ 61)
export {
  saveSparkInterview,
  applySparkInterview,
  deleteSparkInterview,
  importSparkInterviews,
  updateSparkActor,
  setSparkRecordStatus,
  assessSparkSolution,
  createSparkMatch,
  updateSparkMatch,
  deleteSparkMatch,
  notifySparkSubmission,
  canManageSpark,
  isSparkPartner,
  type SparkInterviewInput,
  type SparkInterviewResult,
  type SparkApplySummary,
  type SparkImportSummary,
  type SparkMatchPatch,
  type SparkRecordKind
} from './spark';
export {
  suggestSparkAssessment,
  suggestSparkAssessments,
  draftSparkIntroduction,
  reindexSparkEmbeddings,
  type SparkIntroDraft
} from './spark-ai';
export {
  attachContentItemsToCampaign,
  deleteContentItem,
  markContentItemsUsed,
  pickContentSuggestion,
  setContentItemStatus,
  submitContentTip,
  INBOX_PATH,
  type SubmitTipParams
} from './content-items';
export { logAgentAction } from './audit';
export {
  canWriteField,
  canCreateRecord,
  agentWritableFields,
  agentCreatableCollections,
  type PolicyResult
} from './writable-fields';
export type { Actor, ActorKind, WriteResult, WriteErrorCode } from './types';
export type {
  ActivityKindForWrite,
  ActivityStatus,
  WorkshopStatusForWrite
} from './validators';

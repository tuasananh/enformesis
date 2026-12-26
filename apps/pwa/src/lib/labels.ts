import type { QuestionType } from '@enformesis/shared';

const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  tfng: 'True / False / Not Given',
  ynng: 'Yes / No / Not Given',
  matching_headings: 'Matching Headings',
  matching_info: 'Matching Information',
  matching_features: 'Matching Features',
  matching_sentence_endings: 'Matching Sentence Endings',
  summary_completion: 'Summary Completion',
  sentence_completion: 'Sentence Completion',
  form_note_table_completion: 'Form / Note / Table',
  diagram_map_label: 'Diagram / Map Label',
  mcq_single: 'Multiple Choice (Single)',
  mcq_multi: 'Multiple Choice (Multiple)',
  short_answer: 'Short Answer',
  listening_spelling: 'Listening Spelling',
  distractor_trap: 'Distractor / Trap',
  other: 'Other',
};

export function formatQuestionType(questionType: string): string {
  return (
    QUESTION_TYPE_LABELS[questionType as QuestionType] ??
    questionType.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

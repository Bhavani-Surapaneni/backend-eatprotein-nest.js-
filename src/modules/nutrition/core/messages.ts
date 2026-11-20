/**
 * The words the app shows under a field when a request is rejected
 * (Libraries/Nutrition/Messages.php). {min} and {max} come from the failed rule.
 */
const FIELDS: Record<string, Record<string, string>> = {
  age: {
    REQUIRED: 'Enter your age.',
    INVALID_TYPE: 'Enter age in whole years.',
    OUT_OF_RANGE: 'Enter an age between {min} and {max}.',
  },
  gender: { REQUIRED: 'Choose a gender.', INVALID_OPTION: 'Choose a gender.' },
  weightKg: {
    REQUIRED: 'Enter weight in kg (for example 65).',
    INVALID_TYPE: 'Enter weight in kg (for example 65).',
    OUT_OF_RANGE: 'Enter a weight between {min} and {max} kg.',
  },
  heightFt: {
    REQUIRED: 'Enter height in feet (for example 5.7).',
    INVALID_TYPE: 'Enter height in feet (for example 5.7).',
    OUT_OF_RANGE: 'Enter a height between {min} and {max} ft (for example 5.7).',
  },
  action: { REQUIRED: 'Send an action.', INVALID_OPTION: 'Send one of the supported actions.' },
  scope: {
    REQUIRED: 'Choose whose goal this is: FAMILY or SELF.',
    INVALID_OPTION: 'Choose whose goal this is: FAMILY or SELF.',
  },
  dailyProteinGoal: {
    REQUIRED: 'Enter a daily protein goal in grams.',
    INVALID_TYPE: 'Enter a daily protein goal in grams.',
    OUT_OF_RANGE: 'Enter a goal between {min} and {max} g.',
  },
  heightCm: {
    REQUIRED: 'Enter height in centimetres (for example 170).',
    INVALID_TYPE: 'Enter height in centimetres (for example 170).',
    OUT_OF_RANGE: 'Enter a height between {min} and {max} cm (for example 170).',
  },
  category: { REQUIRED: 'Choose one of the options.', INVALID_OPTION: 'Choose one of the options.' },
  activityLevel: { REQUIRED: 'Choose how active you are.', INVALID_OPTION: 'Choose how active you are.' },
  goal: { REQUIRED: 'Choose a goal.', INVALID_OPTION: 'Choose a goal.' },
  fitnessGoal: {
    INVALID_OPTION: 'Choose a goal.',
    GOAL_NOT_FOR_SELF: 'Healthy Growth is for children. Choose another goal for yourself.',
  },
  photo: { REQUIRED: 'Choose a photo.', INVALID_TYPE: 'Use a JPG, PNG or WebP photo.' },
  foodPreference: { INVALID_OPTION: 'Choose a food preference.' },
  name: {
    REQUIRED: 'Enter a name.',
    TOO_LONG: 'Keep the name under {max} characters.',
    INVALID_TYPE: 'Enter a name.',
  },
  relation: {
    REQUIRED: 'Choose how this person is related to you.',
    INVALID_OPTION: 'Choose how this person is related to you.',
    SELF_EXISTS: "You're already in your family list.",
    SELF_LOCKED: 'Your own entry always stays as Self.',
  },
  proteinGoalOverride: { OUT_OF_RANGE: 'Enter a goal between {min} and {max} g.' },
  proteinGoal: {
    REQUIRED: 'Send a goal, or null to use the automatic goal.',
    OUT_OF_RANGE: 'Enter a goal between {min} and {max} g.',
  },
  dateOfBirth: { INVALID_FORMAT: 'Enter the date as YYYY-MM-DD.', INVALID: 'Enter a real date of birth.' },
  idToken: { REQUIRED: 'Sign in again.' },
};

/** User-facing text for a field's error, or null when the field has no entry. */
export function forField(field: string, code: string, rule: Record<string, unknown> = {}): string | null {
  let text = FIELDS[field]?.[code] ?? null;
  if (text === null) return null;
  for (const k of ['min', 'max']) {
    if (rule[k] !== undefined && rule[k] !== null) text = text.replace(`{${k}}`, String(rule[k]));
  }
  // A rule without both bounds: drop the half-filled sentence for the plain one.
  if (text.includes('{')) return FIELDS[field]?.REQUIRED ?? null;
  return text;
}

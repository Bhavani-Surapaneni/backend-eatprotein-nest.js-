import { round } from '../../../common/php/php';
import { ApiError, Problem } from './api-error';
import * as Dto from './dto';
import { Input, isAssoc } from './input';
import { forField } from './messages';

/** Request parsing for the one-endpoint "Me" screen (Libraries/Nutrition/MeDto.php). */

export const ACTIONS = [
  'UPDATE_PROFILE',
  'UPDATE_NUTRITION_SETTINGS',
  'ADD_FAMILY_MEMBER',
  'UPDATE_FAMILY_MEMBER',
  'DELETE_FAMILY_MEMBER',
  'UPDATE_PROTEIN_GOAL',
  'CLEAR_PROTEIN_GOAL',
  'UPLOAD_FAMILY_PHOTO',
  'DELETE_FAMILY_PHOTO',
];
export const SCOPES = ['FAMILY', 'SELF'];
export const GOAL_MAX: Record<string, number> = { FAMILY: 2000, SELF: 500 };
export const CM_PER_FT = 30.48;
const HEIGHT_FT = { min: 1, max: 8.5 };
const PROFILE_FIELDS = ['category', 'age', 'dateOfBirth', 'gender', 'weightKg', 'heightFt', 'activityLevel', 'fitnessGoal', 'foodPreference'];
const SETTINGS_FIELDS = ['activityLevel', 'fitnessGoal', 'foodPreference'];
const MEMBER_FIELDS = [
  'name',
  'relation',
  'category',
  'age',
  'dateOfBirth',
  'gender',
  'weightKg',
  'heightFt',
  'activityLevel',
  'fitnessGoal',
  'foodPreference',
  'proteinGoalOverride',
];

type Body = Record<string, any>;

export const cmToFt = (cm: number | null | undefined): number | null => (cm === null || cm === undefined ? null : round(cm / CM_PER_FT, 2));

export function command(body: Body, multipart: boolean): { action: string; data: Body } {
  const input = new Input(body);
  const action = input.oneOf('action', ACTIONS, { required: true });
  if (multipart) {
    input.rejectUnknown(['action', 'id']);
    if (action !== null && action !== 'UPLOAD_FAMILY_PHOTO') {
      input.fail('action', 'must be sent as JSON (multipart is only for UPLOAD_FAMILY_PHOTO)', 'INVALID_FORMAT');
    }
    input.done();
    return { action: action as string, data: { id: body.id ?? null } };
  }
  input.rejectUnknown(['action', 'data']);
  const data = body.data ?? [];
  if (!isAssoc(data)) input.fail('data', 'must be an object', 'INVALID_TYPE');
  input.done();
  return { action: action as string, data: Array.isArray(data) ? {} : data };
}

function nonEmpty(fields: Body): Body {
  if (!Object.keys(fields).length) throw ApiError.badRequest('No fields to update', null, 'NO_FIELDS');
  return fields;
}

function fromError(e: ApiError, heightReported: boolean): Problem[] {
  const out: Problem[] = [];
  const legacy = Array.isArray(e.details) ? (e.details as string[]) : [];
  (e.errors ?? []).forEach((p0, i) => {
    let p: Problem = { ...p0 };
    if (p.field === 'heightCm') {
      if (heightReported) return;
      p = { field: 'heightFt', code: p.code, message: forField('heightFt', p.code, HEIGHT_FT) ?? p.message };
    }
    out.push({ ...p, legacy: legacy[i] ?? `${p.field} ${p.message}` });
  });
  return out;
}

/** Accepts heightFt, hands heightCm to the parser, and reports its height errors as heightFt. */
function withFeet(data: Body, allowed: string[], heightRequired: boolean, parse: (body: Body) => Body): Body {
  const input = new Input(data);
  input.rejectUnknown(allowed);
  const body: Body = { ...data };
  delete body.heightFt;
  if (input.sent('heightFt') || heightRequired) {
    const ft = input.number('heightFt', { required: heightRequired, ...HEIGHT_FT });
    if (ft !== null) body.heightCm = round(ft * CM_PER_FT, 1);
    else if (input.sent('heightFt') && !input.has('heightFt')) body.heightCm = null;
  }
  let problems = input.errors();
  let result: Body | null = null;
  try {
    result = parse(body);
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
    if (e.errorCode !== 'VALIDATION_FAILED') {
      if (problems.length) throw ApiError.validation(problems);
      throw e;
    }
    const heightReported = problems.some((p) => p.field === 'heightFt');
    problems = [...problems, ...fromError(e, heightReported)];
  }
  if (problems.length) throw ApiError.validation(problems);
  return result as Body;
}

export const profile = (data: Body): Body => nonEmpty(withFeet(data, PROFILE_FIELDS, false, (body) => Dto.userProfile(body)));

export function settings(data: Body): Body {
  const input = new Input(data);
  input.rejectUnknown(SETTINGS_FIELDS);
  input.done();
  return nonEmpty(Dto.userProfile(data));
}

export function member(data: Body, partial: true): { id: number; fields: Body };
export function member(data: Body, partial: false): Body;
export function member(data: Body, partial: boolean): Body {
  const fields = partial ? ['id', ...MEMBER_FIELDS] : MEMBER_FIELDS;
  let id: number | null = null;
  const dto = withFeet(data, fields, !partial, (body) => {
    let rest = body;
    if (partial) {
      const input = new Input(body);
      id = input.int('id', { required: true, positive: true });
      input.done();
      rest = { ...body };
      delete rest.id;
    }
    return Dto.familyMember(rest, partial);
  });
  return partial ? { id: id as unknown as number, fields: dto } : dto;
}

export function memberId(data: Body, fromForm = false): number {
  const input = new Input(data);
  input.rejectUnknown(['id']);
  const id = input.int('id', { required: true, positive: true, query: fromForm });
  input.done();
  return id as number;
}

export function goal(data: Body, clear: boolean): { scope: string; dailyProteinGoal: number | null } {
  const input = new Input(data);
  input.rejectUnknown(clear ? ['scope'] : ['scope', 'dailyProteinGoal']);
  const scope = input.oneOf('scope', SCOPES, { required: true });
  let value: number | null = null;
  if (!clear) value = input.number('dailyProteinGoal', { required: true, min: 0, max: GOAL_MAX[scope ?? 'SELF'] });
  input.done();
  return { scope: scope as string, dailyProteinGoal: value };
}

export const PERSON_TYPES = ['SELF', 'FAMILY_MEMBER'];
const PERSON_FIELDS = ['category', 'age', 'gender', 'weightKg', 'heightFt'];
const PERSON_REQUIRED = ['age', 'gender', 'weightKg', 'heightFt'];

/** POST protein-plan: one person (self or a family member) from the calculator screen. */
export function person(body: Body, badge: (relation: string | null, gender: string | null) => string) {
  const input = new Input(body);
  const type = input.oneOf('type', PERSON_TYPES, { required: true });
  const family = type === 'FAMILY_MEMBER';
  input.rejectUnknown(['type', 'date', 'relation', 'name', ...PERSON_FIELDS, ...(family || type === null ? ['id'] : [])]);
  let relation: string | null = null;
  if (family) relation = input.oneOf('relation', Dto.RELATIONS.filter((r) => r !== 'SELF'), { required: true });
  const id = family ? input.int('id', { positive: true }) : null;
  if (id === null) {
    for (const field of PERSON_REQUIRED) if (!input.sent(field)) input.fail(field, 'is required', 'REQUIRED');
  }
  const date = input.sent('date') ? Dto.dayQuery({ date: body.date }) : null;
  input.done();
  const data: Body = {};
  for (const f of Object.keys(body)) if (PERSON_FIELDS.includes(f)) data[f] = body[f];
  if (id === null && !('category' in data)) data.category = 'ADULT';
  const out = { type: type as string, date, relation, id };
  if (!family) return { ...out, profile: profile(data) };
  if (id !== null) {
    if (input.sent('name')) data.name = body.name;
    if (input.sent('relation')) data.relation = relation;
    return { ...out, member: member({ ...data, id: 'id' in data ? data.id : id }, true).fields };
  }
  const name = input.sent('name') ? body.name : badge(relation, typeof body.gender === 'string' ? body.gender : null);
  return { ...out, member: member({ ...data, name: 'name' in data ? data.name : name, relation: 'relation' in data ? data.relation : relation }, false) };
}

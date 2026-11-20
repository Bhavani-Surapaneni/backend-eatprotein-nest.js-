import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { realpathSync, statSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { UploadStorage } from '../../../common/files/upload-storage.service';
import { UploadedFile } from '../../../common/http/legacy-request';
import { phpDate } from '../../../common/php/date';
import { round } from '../../../common/php/php';
import { sniffMime } from '../../../common/validation/legacy-validator';
import { AppConfig } from '../../../config/app-config';
import { ApiError } from '../core/api-error';
import * as MeDto from '../core/me-dto';
import { NutritionAuth } from '../core/nutrition-auth.service';
import { NutritionDb } from '../core/nutrition-db';
import { dayInsights, recommend } from '../engine/advice';
import { addDays, ageOn, mealAt, todayIst } from '../engine/dates';
import { energySplit, sumMacros } from '../engine/nutrition-engine';
import * as ProteinCalculator from '../engine/protein-calculator';
import { allowedDiets, coverage, daily, unavailableFor } from '../engine/targets-diet-portion';
import { CatalogService } from './catalog.service';
import { NutritionService } from './products.services';
import { ShopRepo } from './repositories';
import { FamilyPacksService } from './storefront.services';

type Row = Record<string, any>;
const pick = (row: Row, keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => keys.includes(k)));
const omit = (row: Row, keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
const phpRoundInt = (v: number) => Math.trunc(round(v));

/* ───────────── PhotoUrls (Libraries/Nutrition/PhotoUrls.php) ───────────── */

const PHOTO_PURPOSE = 'family-photo';
const ROUND_SECONDS = 600;

/** Signed, expiring links to family photos (rounded so the URL is cacheable for a while). */
@Injectable()
export class PhotoUrls {
  constructor(
    private readonly auth: NutritionAuth,
    private readonly config: AppConfig,
  ) {}

  private signature(memberId: number, photoPath: string, expires: number): string {
    return createHmac('sha256', this.auth.signingKey(PHOTO_PURPOSE)).update(`${memberId}|${photoPath}|${expires}`).digest('hex');
  }

  forMember(memberId: number, photoPath: string | null, now = Math.floor(Date.now() / 1000)): string | null {
    if (photoPath === null || photoPath === '') return null;
    const ttl = Math.max(60, Math.trunc(this.config.nutrition.photoUrlSeconds));
    const expires = (Math.floor((now + ttl) / ROUND_SECONDS) + 1) * ROUND_SECONDS;
    return `nutrition/photo/${memberId}?${new URLSearchParams({ exp: String(expires), sig: this.signature(memberId, photoPath, expires) })}`;
  }

  isValid(memberId: number, photoPath: string, expires: unknown, signature: unknown, now = Math.floor(Date.now() / 1000)): boolean {
    if (typeof signature !== 'string' || (typeof expires !== 'string' && typeof expires !== 'number') || !/^\d+$/.test(String(expires))) return false;
    const exp = parseInt(String(expires), 10);
    if (exp < now) return false;
    const expected = Buffer.from(this.signature(memberId, photoPath, exp));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  }
}

/* ───────────── Accounts (Libraries/Nutrition/Accounts.php) ───────────── */

const CUSTOMER_ROLE = 'USER';

@Injectable()
export class AccountsService {
  constructor(private readonly db: NutritionDb) {}

  byPhone(digits: string): Promise<Row | null> {
    return this.db.row(
      `SELECT u.id, u.name, u.email, u.phone, u.password, u.status, r.name AS role
       FROM user u LEFT JOIN role r ON r.id = u.role_id
       WHERE RIGHT(REPLACE(REPLACE(REPLACE(u.phone, ' ', ''), '-', ''), '+', ''), 10) = ?
       ORDER BY u.id LIMIT 1`,
      [digits],
    );
  }

  /** The legacy customer account for a verified phone, created on first sign-in (one at a time per number). */
  async findOrCreateForPhone(digits: string, osType: string | null = null): Promise<Row> {
    const row = await this.byPhone(digits);
    if (row) return { ...row, created: false };
    const lock = `eatprotein-signup:${digits}`;
    return this.db.withSession(async () => {
      const got = await this.db.row('SELECT GET_LOCK(?, 5) AS ok', [lock]);
      if (Math.trunc(Number(got?.ok ?? 0)) !== 1) throw new Error('Could not lock the sign-up for this number');
      try {
        const again = await this.byPhone(digits);
        if (again) return { ...again, created: false };
        const role = await this.db.row('SELECT id FROM role WHERE name = ?', [CUSTOMER_ROLE]);
        if (!role) throw new Error(`Role ${CUSTOMER_ROLE} is missing`);
        const now = phpDate('Y-m-d H:i:s');
        await this.db.insert('user', {
          referralcode: `EPU${digits.slice(-6)}`,
          refer_by: '',
          referrer_code: '',
          super_user_id: 0,
          fo_share: 0,
          radius: 0,
          organization_id: 0,
          image_path: '',
          name: '',
          phone: digits,
          email: '',
          password: '',
          role_id: Math.trunc(Number(role.id)),
          platform: '',
          notification_token: '',
          os_type: osType ?? 'ANDROID',
          device_meta: '',
          created_at: now,
          updated_at: now,
          deleted_at: '0000-00-00 00:00:00',
          status: 'ACTIVE',
          db_latitude: 0,
          db_longitude: 0,
          db_status: 'OFF',
          db_rating: 0,
        });
        return { ...((await this.byPhone(digits)) as Row), created: true };
      } finally {
        await this.db.row('SELECT RELEASE_LOCK(?) AS ok', [lock]);
      }
    });
  }
}

/* ───────────── UserProfiles (Libraries/Nutrition/UserProfiles.php) ───────────── */

export const PROFILE_COLUMNS: Record<string, string> = {
  weightKg: 'weight_kg',
  heightCm: 'height_cm',
  dateOfBirth: 'date_of_birth',
  dobEstimated: 'dob_estimated',
  gender: 'gender',
  lifeStage: 'life_stage',
  activityLevel: 'activity_level',
  fitnessGoal: 'fitness_goal',
  foodPreference: 'food_preference',
};
const SELF_COLUMNS = ['date_of_birth', 'dob_estimated', 'gender', 'life_stage', 'weight_kg', 'height_cm', 'activity_level', 'fitness_goal', 'food_preference'];

export type ProfileResult = Row & { missingFields?: string[]; body?: Row; diet?: string | null; targets?: Row | null; targetsUnavailable?: Row | null; assumed?: string[] };

@Injectable()
export class UserProfilesService {
  constructor(private readonly db: NutritionDb) {}

  async find(userId: string) {
    const r = await this.db.row('SELECT * FROM nutrition_user_profile WHERE user_id = ?', [userId]);
    const dob: string | null = r?.date_of_birth ?? null;
    return {
      age: dob ? ageOn(dob) : null,
      weightKg: NutritionDb.num(r?.weight_kg ?? null),
      heightCm: NutritionDb.num(r?.height_cm ?? null),
      dateOfBirth: dob,
      dobEstimated: !!r?.dob_estimated && r.dob_estimated !== '0',
      gender: r?.gender ?? null,
      lifeStage: r?.life_stage ?? 'NONE',
      activityLevel: r?.activity_level ?? null,
      fitnessGoal: r?.fitness_goal ?? null,
      foodPreference: r?.food_preference ?? null,
    };
  }

  /** Saves profile fields, keeps the SELF family member in step, and returns the updated view. */
  async save(userId: string, fields: Row) {
    const row: Row = {};
    for (const [field, value] of Object.entries(fields)) row[PROFILE_COLUMNS[field]] = value;
    const selfMemberId = await this.db.transaction(async () => {
      const current = await this.db.row('SELECT * FROM nutrition_user_profile WHERE user_id = ? FOR UPDATE', [userId]);
      const merged: Row = { ...(current ?? {}), ...row };
      const dob = merged.date_of_birth ?? null;
      const problems = ProteinCalculator.personProblems(
        dob ? ageOn(dob) : null,
        merged.gender ?? null,
        merged.life_stage ?? null,
        NutritionDb.num(merged.weight_kg ?? null),
        NutritionDb.num(merged.height_cm ?? null),
      );
      if (problems.length) throw ApiError.validation(problems);
      const now = NutritionDb.now();
      if (current) {
        if (Object.keys(row).length) await this.db.db.knex('nutrition_user_profile').where('user_id', userId).update({ ...row, updated_at: now });
      } else if (Object.keys(row).length) {
        await this.db.insert('nutrition_user_profile', { ...row, user_id: userId, created_at: now, updated_at: now });
      }
      return this.syncSelf(userId);
    });
    const profile = await this.tryGet(userId);
    const out: Row = this.forApi({ profile: await this.find(userId), ...(profile.missingFields ? { profileIncomplete: profile } : profile) });
    out.protein = profile.body ? this.protein(profile.body) : null;
    out.selfMemberId = selfMemberId;
    out.onboarding = await this.onboarding(userId, profile);
    return out;
  }

  /** The id of the user's SELF family member, if any. */
  async selfId(userId: string): Promise<number | null> {
    const row = await this.db.row("SELECT id FROM nutrition_family_member WHERE user_id = ? AND relation = 'SELF' AND deleted_at IS NULL ORDER BY id LIMIT 1", [userId]);
    return row ? Math.trunc(Number(row.id)) : null;
  }

  /** Family.php syncSelf: copies the profile onto the SELF member (creating it once the profile has DOB and gender). */
  async syncSelf(userId: string): Promise<number | null> {
    const selfId = await this.selfId(userId);
    const p = await this.db.row('SELECT * FROM nutrition_user_profile WHERE user_id = ?', [userId]);
    if (!p || !p.date_of_birth || !p.gender) return selfId;
    const row = pick(p, SELF_COLUMNS);
    const now = NutritionDb.now();
    if (selfId !== null) {
      await this.db.db.knex('nutrition_family_member').where('id', selfId).update({ ...row, updated_at: now });
      return selfId;
    }
    const account = await this.db.row('SELECT name FROM user WHERE id = ?', [userId]);
    const name = String(account?.name ?? '').trim();
    let id = 0;
    try {
      id = await this.db.insert('nutrition_family_member', {
        ...row,
        user_id: userId,
        name: [...(name !== '' ? name : 'Me')].slice(0, 100).join(''),
        relation: 'SELF',
        created_at: now,
        updated_at: now,
      });
    } catch (e) {
      if (!/duplicate/i.test((e as Error).message)) throw e;
      id = 0;
    }
    if (id > 0) return id;
    const existing = await this.selfId(userId);
    if (existing === null) throw new Error('Could not create the SELF family member');
    await this.db.db.knex('nutrition_family_member').where('id', existing).update({ ...row, updated_at: now });
    return existing;
  }

  /** lifeStage is shown as the calculator category. */
  forApi(result: Row): Row {
    const out: Row = { ...result };
    for (const key of ['profile', 'body']) {
      if (out[key] === null || out[key] === undefined) continue;
      const part: Row = out[key];
      const category = ProteinCalculator.categoryOf(part.lifeStage ?? null, part.age ?? null);
      const view: Row = {};
      for (const [k, v] of Object.entries(part)) {
        if (k === 'lifeStage') view.category = category;
        else view[k] = v;
      }
      out[key] = view;
    }
    return out;
  }

  async get(userId: string): Promise<ProfileResult> {
    const profile = await this.tryGet(userId);
    if (profile.missingFields) {
      throw ApiError.unprocessable('Complete your profile to get personalised nutrition targets', {
        code: 'PROFILE_INCOMPLETE',
        missingFields: profile.missingFields,
      });
    }
    return profile;
  }

  /** The body profile with daily targets, or the fields still missing. */
  async tryGet(userId: string): Promise<ProfileResult> {
    const user = await this.find(userId);
    const weightKg = user.weightKg || null;
    const heightCm = user.heightCm || null;
    if (!weightKg || !heightCm || !user.dateOfBirth || !user.gender) {
      const missing: string[] = [];
      if (!weightKg) missing.push('weightKg');
      if (!heightCm) missing.push('heightCm');
      if (!user.dateOfBirth) missing.push('dateOfBirth');
      if (!user.gender) missing.push('gender');
      return { missingFields: missing };
    }
    const assumed: string[] = [];
    let activityLevel = user.activityLevel;
    if (!activityLevel) {
      activityLevel = 'LIGHTLY_ACTIVE';
      assumed.push('activityLevel');
    }
    let goal = user.fitnessGoal;
    if (!goal) {
      goal = 'MAINTENANCE';
      assumed.push('fitnessGoal');
    }
    const body = { weightKg, heightCm, age: user.age, gender: user.gender, lifeStage: user.lifeStage, activityLevel, goal };
    const unavailable = unavailableFor(user.age);
    return { body, diet: user.foodPreference, targets: unavailable ? null : daily(body as any), targetsUnavailable: unavailable, assumed };
  }

  requireTargets(profile: ProfileResult): void {
    if (profile.targets === null) throw ApiError.unprocessable(profile.targetsUnavailable?.message, profile.targetsUnavailable);
  }

  async onboarding(userId: string, profile: ProfileResult | null = null) {
    const p = profile ?? (await this.tryGet(userId));
    const missing = p.missingFields ?? [];
    return {
      isFirstTime: !(await this.db.row('SELECT user_id FROM nutrition_user_profile WHERE user_id = ?', [userId])),
      profileComplete: !missing.length,
      missingFields: missing,
      nextStep: missing.length ? 'PROFILE' : 'DONE',
    };
  }

  protein(body: Row) {
    const calc = ProteinCalculator.forPerson(body.age, body.lifeStage, body.gender, body.weightKg, body.heightCm);
    return {
      category: calc.category,
      dailyProtein: calc.dailyProtein,
      proteinBasis: 'DRI',
      proteinPerKg: calc.proteinPerKg,
      bmi: calc.bmi,
      bmiCategory: calc.bmiCategory,
      bmiCategoryCode: calc.bmiCategoryCode,
      bmiIsAdultScale: calc.bmiIsAdultScale,
      bmiAdvisory: calc.bmiAdvisory,
    };
  }
}

/* ───────────── Family (Libraries/Nutrition/Family.php) ───────────── */

const MEMBER_COLUMNS: Record<string, string> = {
  name: 'name',
  relation: 'relation',
  dateOfBirth: 'date_of_birth',
  dobEstimated: 'dob_estimated',
  gender: 'gender',
  lifeStage: 'life_stage',
  weightKg: 'weight_kg',
  heightCm: 'height_cm',
  activityLevel: 'activity_level',
  fitnessGoal: 'fitness_goal',
  foodPreference: 'food_preference',
  proteinGoalOverride: 'protein_goal_override',
};
const GOAL_LABELS: Record<string, string> = { WEIGHT_LOSS: 'Weight Loss', MAINTENANCE: 'Maintenance', MUSCLE_GAIN: 'Muscle Gain', HEALTHY_GROWTH: 'Healthy Growth' };
export const GROWTH_AGE = 18;
const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const PHOTO_DIR = 'api/writable/uploads/';

export function badge(relation: string | null, gender: string | null): string {
  const female = gender === 'FEMALE';
  const male = gender === 'MALE';
  switch (relation) {
    case 'SELF':
      return 'Self';
    case 'SPOUSE':
      return female ? 'Wife' : male ? 'Husband' : 'Spouse';
    case 'CHILD':
      return 'Child';
    case 'PARENT':
      return female ? 'Mother' : male ? 'Father' : 'Parent';
    case 'SIBLING':
      return female ? 'Sister' : male ? 'Brother' : 'Sibling';
    default:
      return 'Other';
  }
}

const memberRow = (dto: Row): Row => {
  const row: Row = {};
  for (const [field, value] of Object.entries(dto)) if (MEMBER_COLUMNS[field]) row[MEMBER_COLUMNS[field]] = value;
  return row;
};

const selfExists = () => ApiError.field('relation', 'SELF_EXISTS', 'SELF already exists for this user');
const growthOnSelf = () => ApiError.field('fitnessGoal', 'GOAL_NOT_FOR_SELF', 'HEALTHY_GROWTH is for children, not your own profile');

function photoTooLarge(maxBytes: number): ApiError {
  const mb = (maxBytes / 1048576).toFixed(1).replace(/0+$/, '').replace(/\.$/, '');
  return ApiError.validation([{ field: 'photo', code: 'TOO_LARGE', message: `Choose a photo under ${mb} MB.`, legacy: `photo must be ${mb} MB or smaller` }]);
}

/** The real image type from the file's bytes (getimagesize), never the client's Content-Type. */
function imageMime(file: UploadedFile): string | null {
  const mime = sniffMime({ ...file, mimetype: '' } as UploadedFile);
  return PHOTO_TYPES[mime] ? mime : null;
}

export type Member = Row & { id: number; dailyProtein: number | null; consumedProtein: number };

@Injectable()
export class FamilyService {
  constructor(
    private readonly db: NutritionDb,
    private readonly profiles: UserProfilesService,
    private readonly packs: FamilyPacksService,
    private readonly photos: PhotoUrls,
    private readonly storage: UploadStorage,
    private readonly config: AppConfig,
  ) {}

  async summary(userId: string, date: string | null = null) {
    const day = date || todayIst();
    const eaten = await this.consumedByDate(userId, day);
    const rows = await this.db.rows("SELECT * FROM nutrition_family_member WHERE user_id = ? AND deleted_at IS NULL ORDER BY relation = 'SELF' DESC, id", [userId]);
    const members = rows.map((r) => this.present(r, eaten.get(Math.trunc(Number(r.id))) ?? 0));
    let familyProtein = 0;
    let familyEaten = 0;
    for (const m of members) {
      familyProtein += Math.trunc(m.dailyProtein ?? 0);
      familyEaten += Math.trunc(m.consumedProtein ?? 0);
    }
    const setting = await this.db.row('SELECT protein_goal FROM nutrition_family_setting WHERE user_id = ?', [userId]);
    const manual = setting?.protein_goal !== null && setting?.protein_goal !== undefined ? phpRoundInt(Number(setting.protein_goal)) : null;
    const goal = manual ?? familyProtein;
    return {
      date: day,
      members,
      memberCount: members.length,
      familyProtein,
      familyConsumed: familyEaten,
      proteinGoal: goal,
      goalIsManual: manual !== null,
      percent: goal > 0 ? phpRoundInt((familyEaten * 100) / goal) : 0,
    };
  }

  async planner(userId: string, date: string | null = null) {
    const s = await this.summary(userId, date);
    return { ...s, proteinGoalBasis: s.goalIsManual ? 'Your custom goal' : 'Based on age, weight & life stage', recommendedPacks: await this.packs.forPlanner() };
  }

  async setPhoto(userId: string, id: number, file: UploadedFile | null) {
    const row = await this.row(userId, id);
    const maxBytes = PHOTO_MAX_BYTES;
    if (!file || !file.size) throw ApiError.field('photo', 'REQUIRED', 'is required (multipart field "photo")');
    const mime = imageMime(file);
    const ext = mime ? PHOTO_TYPES[mime] : null;
    if (!ext) throw ApiError.field('photo', 'INVALID_TYPE', 'must be a JPG, PNG or WebP image');
    if (file.size > maxBytes) throw photoTooLarge(maxBytes);
    const folder = `family/${userId.replace(/\D/g, '')}`;
    const stored = await this.storage.store(file, folder, `${id}-${randomBytes(6).toString('hex')}.${ext}`);
    await this.writeRow(userId, id, { photo_path: PHOTO_DIR + stored });
    this.deletePhotoFile(row.photo_path ?? null);
    return this.presentToday(userId, id);
  }

  /** A member's stored photo file, only inside writable/uploads/family. */
  async storedPhoto(memberId: number): Promise<{ path: string; file: string } | null> {
    const row = await this.db.row('SELECT photo_path FROM nutrition_family_member WHERE id = ? AND deleted_at IS NULL', [memberId]);
    const photoPath: string | null = row?.photo_path ?? null;
    const file = this.resolvePhoto(photoPath);
    return file && photoPath ? { path: photoPath, file } : null;
  }

  private resolvePhoto(photoPath: string | null): string | null {
    if (!photoPath || !photoPath.startsWith(`${PHOTO_DIR}family/`)) return null;
    try {
      const base = realpathSync(path.join(this.config.writablePath, 'uploads', 'family'));
      const file = realpathSync(path.join(this.config.writablePath, 'uploads', photoPath.slice(PHOTO_DIR.length)));
      if (!file.startsWith(base + path.sep) || !statSync(file).isFile()) return null;
      return file;
    } catch {
      return null;
    }
  }

  async removePhoto(userId: string, id: number) {
    const row = await this.row(userId, id);
    await this.writeRow(userId, id, { photo_path: null });
    this.deletePhotoFile(row.photo_path ?? null);
    return this.presentToday(userId, id);
  }

  private deletePhotoFile(photoPath: string | null): void {
    const file = this.resolvePhoto(photoPath);
    if (!file) return;
    try {
      unlinkSync(file);
    } catch {
      /* @unlink */
    }
  }

  private async presentToday(userId: string, id: number) {
    const eaten = await this.consumedByDate(userId, todayIst());
    return this.present(await this.row(userId, id), eaten.get(id) ?? 0);
  }

  /** Protein eaten per member that day; the user's own logs count for the SELF member. */
  async consumedByDate(userId: string, date: string): Promise<Map<number, number>> {
    const rows = await this.db.rows(
      `SELECT member_id, SUM(protein) AS protein FROM nutrition_food_log
       WHERE user_id = ? AND log_date = ? AND deleted_at IS NULL
       GROUP BY member_id`,
      [userId, date],
    );
    const out = new Map<number, number>();
    let own = 0;
    for (const r of rows) {
      const grams = phpRoundInt(NutritionDb.num(r.protein) ?? 0);
      if (r.member_id === null) own = grams;
      else out.set(Math.trunc(Number(r.member_id)), grams);
    }
    const selfId = await this.selfId(userId);
    if (selfId !== null) out.set(selfId, (out.get(selfId) ?? 0) + own);
    return out;
  }

  selfId(userId: string): Promise<number | null> {
    return this.profiles.selfId(userId);
  }

  async assertOwns(userId: string, memberId: number): Promise<void> {
    await this.row(userId, memberId);
  }

  async progress(userId: string, memberId: number, date: string) {
    const eaten = await this.consumedByDate(userId, date);
    const m = this.present(await this.row(userId, memberId), eaten.get(memberId) ?? 0);
    return { memberId: m.id, name: m.name, dailyProtein: m.dailyProtein, consumedProtein: m.consumedProtein, remainingProtein: m.remainingProtein, percent: m.percent };
  }

  async create(userId: string, dto: Row) {
    if ((dto.relation ?? null) === 'SELF') {
      if ((await this.selfId(userId)) !== null) throw selfExists();
      if ((dto.fitnessGoal ?? null) === 'HEALTHY_GROWTH') throw growthOnSelf();
      const selfId = await this.db.transaction(async () => {
        const saved = await this.profiles.save(userId, pick(dto, Object.keys(PROFILE_COLUMNS)));
        await this.writeRow(userId, saved.selfMemberId, omit(memberRow(dto), SELF_COLUMNS));
        return saved.selfMemberId as number;
      });
      return this.present(await this.row(userId, selfId), (await this.consumedByDate(userId, todayIst())).get(selfId) ?? 0);
    }
    this.assertFits(memberRow(dto));
    const now = NutritionDb.now();
    const id = await this.db.insert('nutrition_family_member', { ...memberRow(dto), user_id: userId, created_at: now, updated_at: now });
    return this.present(await this.row(userId, id));
  }

  async update(userId: string, id: number, dto: Row) {
    const current = await this.row(userId, id);
    const row = memberRow(dto);
    const isSelf = current.relation === 'SELF';
    const becomesSelf = !isSelf && (dto.relation ?? null) === 'SELF';
    if (isSelf && dto.relation !== undefined && dto.relation !== null && dto.relation !== 'SELF') {
      throw ApiError.field('relation', 'SELF_LOCKED', 'of the SELF member cannot change');
    }
    if (becomesSelf && (await this.selfId(userId)) !== null) throw selfExists();
    if ((isSelf || becomesSelf) && (dto.fitnessGoal ?? null) === 'HEALTHY_GROWTH') throw growthOnSelf();
    if (isSelf || becomesSelf) {
      await this.db.transaction(async () => {
        if (becomesSelf) await this.writeRow(userId, id, { relation: 'SELF' });
        const merged: Row = { ...current, ...row };
        const profile: Row = {};
        for (const [field, column] of Object.entries(PROFILE_COLUMNS)) {
          if (becomesSelf ? column in merged : field in dto) profile[field] = merged[column];
        }
        await this.profiles.save(userId, profile);
        await this.writeRow(userId, id, omit(row, [...SELF_COLUMNS, 'relation']));
      });
    } else {
      this.assertFits({ ...current, ...row });
      await this.writeRow(userId, id, row);
    }
    const eaten = await this.consumedByDate(userId, todayIst());
    return this.present(await this.row(userId, id), eaten.get(id) ?? 0);
  }

  async remove(userId: string, id: number): Promise<void> {
    const row = await this.row(userId, id);
    if (row.relation === 'SELF') throw ApiError.conflict("You can't remove yourself from the family.", 'SELF_NOT_REMOVABLE');
    await this.db.exec('UPDATE nutrition_family_member SET deleted_at = ?, photo_path = NULL WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [
      NutritionDb.now(),
      id,
      userId,
    ]);
    this.deletePhotoFile(row.photo_path ?? null);
  }

  async selfOverride(userId: string): Promise<number | null> {
    const row = await this.db.row(
      "SELECT protein_goal_override FROM nutrition_family_member WHERE user_id = ? AND relation = 'SELF' AND deleted_at IS NULL ORDER BY id LIMIT 1",
      [userId],
    );
    return row?.protein_goal_override !== null && row?.protein_goal_override !== undefined ? phpRoundInt(Number(row.protein_goal_override)) : null;
  }

  async setGoal(userId: string, goal: number | null) {
    const now = NutritionDb.now();
    if (await this.db.row('SELECT user_id FROM nutrition_family_setting WHERE user_id = ?', [userId])) {
      await this.db.db.knex('nutrition_family_setting').where('user_id', userId).update({ protein_goal: goal, updated_at: now });
    } else {
      await this.db.insert('nutrition_family_setting', { user_id: userId, protein_goal: goal, created_at: now, updated_at: now });
    }
    return this.summary(userId);
  }

  private async writeRow(userId: string, id: number, row: Row): Promise<void> {
    if (!Object.keys(row).length) return;
    await this.db.db.knex('nutrition_family_member').where('id', id).where('user_id', userId).update({ ...row, updated_at: NutritionDb.now() });
  }

  private async row(userId: string, id: number): Promise<Row> {
    const row = await this.db.row('SELECT * FROM nutrition_family_member WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [id, userId]);
    if (!row) throw ApiError.notFound(`Family member ${id} not found`);
    return row;
  }

  private assertFits(r: Row): void {
    const dob = r.date_of_birth ?? null;
    const problems = ProteinCalculator.personProblems(
      dob ? ageOn(dob) : null,
      r.gender ?? null,
      r.life_stage ?? null,
      NutritionDb.num(r.weight_kg ?? null),
      NutritionDb.num(r.height_cm ?? null),
    );
    if (problems.length) throw ApiError.validation(problems);
  }

  present(r: Row, consumed = 0): Member {
    const dob: string | null = r.date_of_birth ?? null;
    const age = dob ? ageOn(dob) : null;
    const weightKg = NutritionDb.num(r.weight_kg ?? null);
    const heightCm = NutritionDb.num(r.height_cm ?? null);
    const override = r.protein_goal_override !== null && r.protein_goal_override !== undefined ? NutritionDb.num(r.protein_goal_override) : null;
    const gender: string | null = r.gender ?? null;
    let goal: string | null = r.fitness_goal ?? null;
    if (goal === null && age !== null) goal = age < GROWTH_AGE ? 'HEALTHY_GROWTH' : 'MAINTENANCE';
    const genderLabel = ({ MALE: 'Male', FEMALE: 'Female', OTHER: 'Other' } as Record<string, string>)[gender ?? ''] ?? null;
    const id = Math.trunc(Number(r.id));
    const out: Row = {
      id,
      name: r.name ?? null,
      relation: r.relation ?? null,
      isSelf: (r.relation ?? null) === 'SELF',
      badge: badge(r.relation ?? null, gender),
      imagePath: this.photos.forMember(id, r.photo_path ?? null),
      subtitle: [age !== null ? `${age} yrs` : null, genderLabel].filter((s) => !!s).join(' • '),
      goalLabel: goal !== null ? (GOAL_LABELS[goal] ?? null) : null,
      dateOfBirth: dob,
      dobEstimated: !!r.dob_estimated && r.dob_estimated !== '0',
      age,
      gender: r.gender ?? null,
      weightKg,
      heightCm,
      activityLevel: r.activity_level ?? null,
      fitnessGoal: r.fitness_goal ?? null,
      foodPreference: r.food_preference ?? null,
      proteinGoalOverride: override,
    };
    if (age !== null && weightKg && heightCm) {
      const calc = ProteinCalculator.forPerson(age, r.life_stage ?? null, r.gender ?? null, weightKg, heightCm);
      out.category = calc.category;
      out.computedProtein = calc.dailyProtein;
      out.dailyProtein = override !== null ? phpRoundInt(override) : calc.dailyProtein;
      out.proteinBasis = override !== null ? 'MANUAL' : 'DRI';
      out.proteinPerKg = calc.proteinPerKg;
      out.bmi = calc.bmi;
      out.bmiCategory = calc.bmiCategory;
      out.bmiCategoryCode = calc.bmiCategoryCode;
      out.bmiIsAdultScale = calc.bmiIsAdultScale;
      out.bmiAdvisory = calc.bmiAdvisory;
    } else {
      out.category = ProteinCalculator.categoryOf(r.life_stage ?? null, age);
      out.computedProtein = null;
      out.dailyProtein = override !== null ? phpRoundInt(override) : null;
      out.proteinBasis = override !== null ? 'MANUAL' : null;
    }
    const target: number | null = out.dailyProtein;
    out.consumedProtein = consumed;
    out.remainingProtein = target !== null ? Math.max(0, target - consumed) : null;
    out.percent = target ? phpRoundInt((consumed * 100) / target) : 0;
    return out as Member;
  }
}

/* ───────────── Diary (Libraries/Nutrition/Diary.php) + the protein ring (Health.php) ───────────── */

const MEALS = ['BREAKFAST', 'LUNCH', 'SNACKS', 'DINNER'];

type Log = Row & { id: string; date: string; meal: string; productId: number; priceId: number | null };

function logFromRow(r: Row): Log {
  return {
    id: r.id,
    userId: r.user_id,
    date: String(r.log_date).slice(0, 10),
    meal: r.meal,
    productId: Math.trunc(Number(r.product_id)),
    priceId: NutritionDb.int(r.price_id),
    productName: r.product_name,
    quantity: Number(r.quantity),
    grams: Number(r.grams),
    calories: Number(r.calories),
    protein: Number(r.protein),
    carbs: Number(r.carbs),
    fat: Number(r.fat),
    fiber: NutritionDb.num(r.fiber),
    createdAt: NutritionDb.iso(r.created_at),
  };
}

const macrosOf = (log: Row) => ({ calories: log.calories, protein: log.protein, carbs: log.carbs, fat: log.fat, fiber: log.fiber });
const snapshotOf = (m: Row) => ({ calories: m.calories, protein: m.protein, carbs: m.carbs, fat: m.fat, fiber: m.fiber ?? null });
const toView = (log: Log) => ({
  id: log.id,
  date: log.date,
  meal: log.meal,
  productId: log.productId,
  priceId: log.priceId,
  productName: log.productName,
  quantity: log.quantity,
  grams: log.grams,
  nutrition: macrosOf(log),
  createdAt: log.createdAt,
});

function remainingOf(targets: Row, eaten: Row) {
  const left = (t: number, e: number) => Math.max(0, Math.round((t - e) * 10) / 10);
  return {
    calories: Math.max(0, Math.round(targets.calories - eaten.calories)),
    protein: left(targets.protein, eaten.protein),
    carbs: left(targets.carbs, eaten.carbs),
    fat: left(targets.fat, eaten.fat),
    fiber: left(targets.fiber ?? 0, eaten.fiber ?? 0),
  };
}

const remainingMessage = (remaining: number | null) =>
  remaining === null ? 'Find your daily protein goal to track it here.' : remaining > 0 ? `Need ${remaining}g more today.` : "You've reached today's protein goal.";

@Injectable()
export class DiaryService {
  constructor(
    private readonly db: NutritionDb,
    private readonly nutrition: NutritionService,
    private readonly catalog: CatalogService,
    private readonly shop: ShopRepo,
    private readonly profiles: UserProfilesService,
    private readonly family: FamilyService,
  ) {}

  /** POST diary */
  async log(userId: string, dto: Row) {
    let memberId: number | null = dto.memberId !== undefined && dto.memberId !== null ? Math.trunc(Number(dto.memberId)) : null;
    if (memberId !== null) await this.family.assertOwns(userId, memberId);
    if (memberId !== null && memberId === (await this.family.selfId(userId))) memberId = null;
    const item = omit(dto, ['date', 'meal', 'memberId']);
    const resolved = await this.nutrition.resolveItem(item);
    const id = randomUUID();
    const now = NutritionDb.now();
    const date: string = dto.date ?? todayIst();
    await this.db.insert('nutrition_food_log', {
      id,
      user_id: userId,
      member_id: memberId,
      log_date: date,
      meal: dto.meal ?? mealAt(),
      product_id: resolved.productId,
      price_id: (resolved as Row).priceId ?? null,
      product_name: [...String(resolved.name)].slice(0, 500).join(''),
      quantity: resolved.quantity,
      grams: resolved.grams,
      created_at: now,
      updated_at: now,
      ...snapshotOf(resolved.nutrition),
    });
    const ring =
      memberId === null
        ? { for: 'USER', memberId: await this.family.selfId(userId), ...(await this.ring(userId, date)) }
        : { for: 'MEMBER', ...(await this.family.progress(userId, memberId, date)) };
    return { ...toView(await this.own(userId, id)), ring };
  }

  /** PATCH diary/:id */
  async update(userId: string, id: string, dto: Row) {
    const log = await this.own(userId, id);
    let portion: Row = {};
    const sent = (k: string) => dto[k] !== undefined && dto[k] !== null;
    if (log.priceId !== null && sent('quantity')) portion = await this.snapshot({ priceId: log.priceId, quantity: dto.quantity });
    else if (log.priceId === null && sent('grams')) portion = await this.snapshot({ productId: log.productId, grams: dto.grams });
    else if (log.priceId === null && sent('quantity')) portion = await this.snapshot({ productId: log.productId, quantity: dto.quantity });
    const row: Row = { ...portion, ...(sent('meal') && !('meal' in portion) ? { meal: dto.meal } : {}) };
    if (Object.keys(row).length) await this.db.db.knex('nutrition_food_log').where('id', id).update({ ...row, updated_at: NutritionDb.now() });
    return toView(await this.own(userId, id));
  }

  /** DELETE diary/:id */
  async remove(userId: string, id: string): Promise<void> {
    await this.own(userId, id);
    await this.db.exec('UPDATE nutrition_food_log SET deleted_at = ? WHERE id = ?', [NutritionDb.now(), id]);
  }

  /** GET diary */
  async day(userId: string, date: string | null) {
    const day = date ?? todayIst();
    const logs = await this.logsFor(userId, day);
    const eaten = sumMacros(logs.map(macrosOf) as any) as Row;
    const profile = await this.profiles.tryGet(userId);
    const meals = MEALS.map((meal) => {
      const mealLogs = logs.filter((log) => log.meal === meal);
      return { meal, totals: sumMacros(mealLogs.map(macrosOf) as any), items: mealLogs.map(toView) };
    });
    const base = { date: day, eaten, energySplit: energySplit(eaten as any), meals };
    if (profile.missingFields) return { ...base, profileIncomplete: { missingFields: profile.missingFields } };
    if (profile.targets === null) return { ...base, targets: null, targetsUnavailable: profile.targetsUnavailable };
    const targets = profile.targets as Row;
    return {
      ...base,
      targets,
      remaining: remainingOf(targets, eaten),
      coverage: coverage(eaten as any, targets as any),
      insights: dayInsights(eaten, targets),
      assumed: profile.assumed,
    };
  }

  /** GET diary/trends */
  async trends(userId: string, q: { days: number; endDate: string | null }) {
    const days = q.days;
    const endDate = q.endDate ?? todayIst();
    const startDate = addDays(endDate, -(days - 1));
    const rows = await this.db.rows(
      `SELECT log_date, SUM(calories) AS calories, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat, SUM(fiber) AS fiber
       FROM nutrition_food_log WHERE user_id = ? AND deleted_at IS NULL AND log_date BETWEEN ? AND ? GROUP BY log_date`,
      [userId, startDate, endDate],
    );
    const byDay = new Map(rows.map((r) => [String(r.log_date).slice(0, 10), r]));
    const profile = await this.profiles.tryGet(userId);
    const targets = (profile.targets ?? null) as Row | null;
    const series: Row[] = [];
    const tenth = (v: unknown) => Math.round(Number(v ?? 0) * 10) / 10;
    for (let i = 0; i < days; i++) {
      const date = addDays(startDate, i);
      const sum = byDay.get(date) ?? null;
      const eaten = {
        calories: Math.round(Number(sum?.calories ?? 0)),
        protein: tenth(sum?.protein),
        carbs: tenth(sum?.carbs),
        fat: tenth(sum?.fat),
        fiber: tenth(sum?.fiber),
      };
      const entry: Row = { date, logged: sum !== null, eaten };
      if (targets) entry.coverage = coverage(eaten, targets as any);
      series.push(entry);
    }
    const logged = series.filter((d) => d.logged);
    const average = (key: string) => (logged.length ? Math.round((logged.reduce((s, d) => s + d.eaten[key], 0) / logged.length) * 10) / 10 : 0);
    let streak = 0;
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i].logged) streak++;
      else if (i === series.length - 1) continue;
      else break;
    }
    const result: Row = {
      startDate,
      endDate,
      days: series,
      daysLogged: logged.length,
      streak,
      averages: { calories: average('calories'), protein: average('protein'), carbs: average('carbs'), fat: average('fat') },
    };
    if (targets) {
      result.targets = targets;
      result.proteinGoalDays = logged.filter((d) => d.eaten.protein >= targets.protein).length;
    }
    return result;
  }

  /** GET diary/recommendations */
  async recommendations(userId: string, q: { date: string | null; meal: string | null; storeId: number | null; limit: number }) {
    const date = q.date ?? todayIst();
    const meal = q.meal ?? mealAt();
    const profile = await this.profiles.get(userId);
    this.profiles.requireTargets(profile);
    const logs = await this.logsFor(userId, date);
    const eaten = sumMacros(logs.map(macrosOf) as any) as Row;
    const targets = profile.targets as Row;
    const remaining = remainingOf(targets, eaten);
    const diets = allowedDiets(profile.diet);
    const eatenToday = new Set(logs.map((l) => l.productId));
    const inStore = q.storeId ? new Set(await this.shop.storeProductIds(q.storeId)) : null;
    const candidates: Row[] = [];
    for (const food of (await this.catalog.all()).values()) {
      if (food.suggestible && diets.includes(food.dietType) && !eatenToday.has(food.productId) && (inStore === null || inStore.has(food.productId))) {
        candidates.push(food);
      }
    }
    const body = profile.body as Row;
    return {
      date,
      meal,
      diet: profile.diet,
      goal: body.goal,
      targets,
      eaten,
      remaining,
      suggestions: recommend({ candidates: candidates as any, remaining, targets: targets as any, goal: body.goal, meal, limit: q.limit }),
    };
  }

  /** Health::ring: today's protein ring for the user. */
  async ring(userId: string, date: string) {
    const r = await this.userRing(userId, date, await this.profiles.tryGet(userId));
    return { dailyProtein: r.dailyProtein ?? null, consumedProtein: r.consumedProtein, remainingProtein: r.remainingProtein ?? null, percent: r.percent ?? 0 };
  }

  /** Health::userRing */
  async userRing(userId: string, date: string, profile: Row): Promise<Row> {
    const day = await this.day(userId, date);
    const consumed = phpRoundInt((day.eaten as Row).protein ?? 0);
    const account = await this.db.row('SELECT name FROM user WHERE id = ?', [userId]);
    const name = String(account?.name ?? '').trim() || null;
    if (profile.missingFields) {
      return { name, consumedProtein: consumed, remainingMessage: remainingMessage(null), profileIncomplete: { missingFields: profile.missingFields } };
    }
    const body = profile.body;
    const calc = ProteinCalculator.forPerson(body.age, body.lifeStage, body.gender, body.weightKg, body.heightCm);
    const override = await this.family.selfOverride(userId);
    const target = override ?? calc.dailyProtein;
    return {
      name,
      category: calc.category,
      dailyProtein: target,
      proteinBasis: override !== null ? 'MANUAL' : 'DRI',
      computedProtein: calc.dailyProtein,
      consumedProtein: consumed,
      remainingProtein: Math.max(0, target - consumed),
      remainingMessage: remainingMessage(Math.max(0, target - consumed)),
      percent: target > 0 ? phpRoundInt((consumed * 100) / target) : 0,
      proteinPerKg: calc.proteinPerKg,
      bmi: calc.bmi,
      bmiCategory: calc.bmiCategory,
      bmiCategoryCode: calc.bmiCategoryCode,
      bmiIsAdultScale: calc.bmiIsAdultScale,
      bmiAdvisory: calc.bmiAdvisory,
    };
  }

  private async logsFor(userId: string, date: string): Promise<Log[]> {
    const rows = await this.db.rows(
      'SELECT * FROM nutrition_food_log WHERE user_id = ? AND log_date = ? AND member_id IS NULL AND deleted_at IS NULL ORDER BY created_at, id',
      [userId, date],
    );
    return rows.map(logFromRow);
  }

  private async own(userId: string, id: string): Promise<Log> {
    const row = await this.db.row('SELECT * FROM nutrition_food_log WHERE id = ? AND user_id = ? AND deleted_at IS NULL', [id, userId]);
    if (!row) throw ApiError.notFound('Food log not found');
    return logFromRow(row);
  }

  private async snapshot(item: Row): Promise<Row> {
    const resolved = await this.nutrition.resolveItem(item);
    return { quantity: resolved.quantity, grams: resolved.grams, ...snapshotOf(resolved.nutrition) };
  }
}

/* ───────────── Health, MyNutrition, ProteinPlan ───────────── */

const FAMILY_ACTIONS = [
  'ADD_FAMILY_MEMBER',
  'UPDATE_FAMILY_MEMBER',
  'DELETE_FAMILY_MEMBER',
  'UPDATE_PROTEIN_GOAL',
  'CLEAR_PROTEIN_GOAL',
  'UPLOAD_FAMILY_PHOTO',
  'DELETE_FAMILY_PHOTO',
];
export const REMOVING_ACTIONS = ['DELETE_FAMILY_MEMBER', 'DELETE_FAMILY_PHOTO', 'CLEAR_PROTEIN_GOAL'];
export const LOGIN_TO_SAVE = 'Login to save your profile';

const withFeet = (person: Row): Row => ({ ...person, heightFt: MeDto.cmToFt(person.heightCm ?? null) });

@Injectable()
export class MyNutritionService {
  constructor(
    private readonly profiles: UserProfilesService,
    private readonly family: FamilyService,
    private readonly diary: DiaryService,
    private readonly packs: FamilyPacksService,
  ) {}

  /** Health.php summary: the home card. */
  async health(userId: string, date: string | null, familySummary: Row | null = null) {
    const day = date || todayIst();
    const profile = await this.profiles.tryGet(userId);
    const user = await this.diary.userRing(userId, day, profile);
    const family = familySummary ?? (await this.family.summary(userId, day));
    const onboarding = await this.profiles.onboarding(userId, profile);
    return {
      date: day,
      state: onboarding.profileComplete ? 'READY' : 'NEEDS_PROFILE',
      onboarding: { ...onboarding, familyCount: family.memberCount, hasSelfMember: (await this.family.selfId(userId)) !== null },
      user,
      family: {
        memberCount: family.memberCount,
        proteinGoal: family.proteinGoal,
        familyProtein: family.familyProtein,
        familyConsumed: family.familyConsumed,
        percent: family.percent,
        goalIsManual: family.goalIsManual,
        members: family.members.map((m: Row) => ({
          id: m.id,
          name: m.name,
          relation: m.relation,
          isSelf: m.isSelf,
          age: m.age,
          category: m.category,
          dailyProtein: m.dailyProtein,
          consumedProtein: m.consumedProtein,
          remainingProtein: m.remainingProtein,
          percent: m.percent,
        })),
      },
    };
  }

  /** GET me */
  async overview(userId: string, date: string | null = null) {
    const day = date || todayIst();
    const family = await this.family.summary(userId, day);
    const health = await this.health(userId, day, family);
    const profile = await this.profiles.tryGet(userId);
    const saved = this.profiles.forApi({ profile: await this.profiles.find(userId) }).profile;
    return {
      date: day,
      state: health.state,
      onboarding: health.onboarding,
      profile: withFeet(saved),
      targets: profile.targets ?? null,
      targetsUnavailable: this.targetsUnavailable(profile),
      healthSummary: health.user,
      family: this.familyBlock(family),
      planner: await this.plannerBlock(family),
      settings: {
        activityLevel: saved.activityLevel,
        fitnessGoal: saved.fitnessGoal,
        foodPreference: saved.foodPreference,
        assumed: profile.assumed ?? [],
        familyProteinGoal: family.goalIsManual ? family.proteinGoal : null,
        selfProteinGoal: await this.family.selfOverride(userId),
        units: { height: 'ft', weight: 'kg', protein: 'g' },
      },
    };
  }

  /** GET me/family */
  async familyView(userId: string, date: string | null = null) {
    const day = date || todayIst();
    const family = await this.family.summary(userId, day);
    return {
      date: day,
      ...this.familyBlock(family),
      ...(await this.plannerBlock(family)),
      familyProteinGoal: family.goalIsManual ? family.proteinGoal : null,
      selfProteinGoal: await this.family.selfOverride(userId),
    };
  }

  async runFamily(userId: string, cmd: { action: string; data: Row }, photo: UploadedFile | null = null) {
    if (!FAMILY_ACTIONS.includes(cmd.action)) {
      throw ApiError.field('action', 'INVALID_OPTION', `must be one of the following values: ${FAMILY_ACTIONS.join(', ')}`);
    }
    const item = await this.apply(userId, cmd, photo);
    return { action: cmd.action, item, family: await this.familyView(userId) };
  }

  async run(userId: string, cmd: { action: string; data: Row }, photo: UploadedFile | null = null) {
    const item = await this.apply(userId, cmd, photo);
    return { action: cmd.action, item, me: await this.overview(userId) };
  }

  private async apply(userId: string, cmd: { action: string; data: Row }, photo: UploadedFile | null): Promise<Row> {
    const data = cmd.data;
    switch (cmd.action) {
      case 'UPDATE_PROFILE':
      case 'UPDATE_NUTRITION_SETTINGS': {
        const fields = cmd.action === 'UPDATE_PROFILE' ? MeDto.profile(data) : MeDto.settings(data);
        const item = await this.profiles.save(userId, fields);
        item.profile = withFeet(item.profile);
        return item;
      }
      case 'ADD_FAMILY_MEMBER':
        return withFeet(await this.family.create(userId, MeDto.member(data, false)));
      case 'UPDATE_FAMILY_MEMBER': {
        const dto = MeDto.member(data, true);
        return withFeet(await this.family.update(userId, dto.id, dto.fields));
      }
      case 'DELETE_FAMILY_MEMBER': {
        const id = MeDto.memberId(data);
        await this.family.remove(userId, id);
        return { id, deleted: true };
      }
      case 'UPDATE_PROTEIN_GOAL':
      case 'CLEAR_PROTEIN_GOAL': {
        const goal = MeDto.goal(data, cmd.action === 'CLEAR_PROTEIN_GOAL');
        return this.setGoal(userId, goal.scope, goal.dailyProteinGoal);
      }
      case 'UPLOAD_FAMILY_PHOTO':
        return withFeet(await this.family.setPhoto(userId, MeDto.memberId(data, true), photo));
      case 'DELETE_FAMILY_PHOTO':
        return withFeet(await this.family.removePhoto(userId, MeDto.memberId(data)));
      default:
        throw ApiError.badRequest('Unsupported action', null, 'UNKNOWN_ACTION');
    }
  }

  private async setGoal(userId: string, scope: string, goal: number | null) {
    if (scope === 'FAMILY') {
      const summary = await this.family.setGoal(userId, goal);
      return { scope: 'FAMILY', proteinGoal: summary.proteinGoal, goalIsManual: summary.goalIsManual };
    }
    const selfId = await this.family.selfId(userId);
    if (selfId === null) {
      throw ApiError.unprocessable('Save your profile first: your own goal is kept on your profile card', {
        code: 'PROFILE_INCOMPLETE',
        missingFields: (await this.profiles.tryGet(userId)).missingFields ?? [],
      });
    }
    const member = await this.family.update(userId, selfId, { proteinGoalOverride: goal });
    return { scope: 'SELF', proteinGoal: member.dailyProtein, goalIsManual: member.proteinGoalOverride !== null };
  }

  private familyBlock(family: Row) {
    return {
      memberCount: family.memberCount,
      members: family.members.map(withFeet),
      familyProtein: family.familyProtein,
      familyConsumed: family.familyConsumed,
      proteinGoal: family.proteinGoal,
      goalIsManual: family.goalIsManual,
      percent: family.percent,
    };
  }

  private async plannerBlock(family: Row) {
    return { proteinGoalBasis: family.goalIsManual ? 'Your custom goal' : 'Based on age, weight & life stage', recommendedPacks: await this.packs.forPlanner() };
  }

  private targetsUnavailable(profile: ProfileResult) {
    if (profile.missingFields) {
      return { code: 'PROFILE_INCOMPLETE', message: 'Complete your profile to get personalised nutrition targets', missingFields: profile.missingFields };
    }
    return profile.targetsUnavailable ?? null;
  }

  /* ProteinPlan.php */

  async savePerson(userId: string, dto: Row) {
    let changedId: number;
    if (dto.type === 'SELF') changedId = (await this.profiles.save(userId, dto.profile)).selfMemberId;
    else if (dto.id !== null) changedId = (await this.family.update(userId, dto.id, dto.member)).id;
    else changedId = (await this.family.create(userId, dto.member)).id;
    return this.people(userId, dto.date, changedId);
  }

  async people(userId: string, date: string | null = null, changedId: number | null = null) {
    const day = date || todayIst();
    return (await this.family.summary(userId, day)).members.map((m) => ({
      id: m.id,
      type: m.isSelf ? 'SELF' : 'FAMILY_MEMBER',
      relation: m.relation,
      name: m.name,
      badge: m.badge,
      category: m.category,
      age: m.age,
      gender: m.gender,
      heightFt: MeDto.cmToFt(m.heightCm),
      weightKg: m.weightKg,
      dailyProtein: m.dailyProtein,
      proteinPerKg: m.proteinPerKg ?? null,
      proteinBasis: m.proteinBasis,
      bmi: m.bmi ?? null,
      bmiCategory: m.bmiCategory ?? null,
      bmiAdvisory: m.bmiAdvisory ?? null,
      date: day,
      proteinIntake: m.consumedProtein,
      remainingProtein: m.remainingProtein,
      percent: m.percent,
      saved: m.id === changedId,
    }));
  }
}

/** Ported from tests/Unit/Nutrition/*Test.php (Auth, PhotoUrls, Dates, ProteinCalculator, NutriScore). */
import jwt from 'jsonwebtoken';
import { AppConfig } from '../../config/app-config';
import { ApiError } from './core/api-error';
import { NutritionAuth, TokenUser } from './core/nutrition-auth.service';
import * as Dates from './engine/dates';
import * as NutriScore from './engine/nutri-score';
import * as PC from './engine/protein-calculator';
import { PhotoUrls } from './services/people.services';

const SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';
const config = (secret = SECRET) =>
  ({
    nutrition: {
      jwtSecret: secret,
      tokenHours: 12,
      adminRoles: ['SUPER_ADMIN', 'ADMIN'],
      rolePermissions: { NUTRITION_EXPERT: ['NUTRITION_REVIEW'], CMS_EMPLOYEE: ['PRODUCT_UPDATE'] },
      photoUrlSeconds: 3600,
    },
  }) as unknown as AppConfig;
const gm = (y: number, m: number, d: number, h = 0, i = 0, s = 0) => Date.UTC(y, m - 1, d, h, i, s) / 1000;
const user = (u: Partial<TokenUser>) => ({ sub: '1', name: null, role: null, permissions: [], type: 'access', ...u }) as TokenUser;

function expectApiError(call: () => unknown, status: number, errorCode?: string) {
  try {
    call();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).status).toBe(status);
    if (errorCode) expect((e as ApiError).errorCode).toBe(errorCode);
    return e as ApiError;
  }
  throw new Error(`Expected ApiError ${status}`);
}

describe('NutritionAuth', () => {
  const auth = new NutritionAuth(config());

  it('issues tokens that round-trip', () => {
    const issued = auth.issue({ id: 42, name: 'Asha', role: 'CMS_EMPLOYEE' });
    expect(issued.expiresIn).toBe(12 * 3600);
    expect(issued.user).toEqual({ id: '42', name: 'Asha', role: 'CMS_EMPLOYEE', permissions: ['PRODUCT_UPDATE'] });
    const u = auth.user(`Bearer ${issued.accessToken}`);
    expect(u.sub).toBe('42');
    expect(u.type).toBe('access');
    expect(u.permissions).toEqual(['PRODUCT_UPDATE']);
  });

  it.each(['', 'abc.def.ghi', 'Basic dXNlcjpwYXNz', 'bearer abc', 'Bearer not-a-jwt'])('rejects the header %p with 401', (header) => {
    expectApiError(() => auth.user(header), 401, 'AUTH_REQUIRED');
  });

  it('rejects forged, expired and non-access tokens', () => {
    const forged = jwt.sign({ sub: '1', type: 'access', role: 'SUPER_ADMIN', exp: Math.floor(Date.now() / 1000) + 60 }, 'x'.repeat(40));
    const expired = jwt.sign({ sub: '1', type: 'access', exp: Math.floor(Date.now() / 1000) - 10 }, SECRET);
    const refresh = jwt.sign({ sub: '1', type: 'refresh', exp: Math.floor(Date.now() / 1000) + 60 }, SECRET);
    for (const token of [forged, expired, refresh]) expectApiError(() => auth.user(`Bearer ${token}`), 401, 'AUTH_REQUIRED');
  });

  it('refuses a short secret', () => {
    expectApiError(() => new NutritionAuth(config('too-short')).issue({ id: 1 }), 500);
  });

  it('maps roles to permissions', () => {
    expect(auth.permissionsFor('SUPER_ADMIN')).toEqual(['PRODUCT_UPDATE']);
    expect(auth.permissionsFor('ADMIN')).toEqual(['PRODUCT_UPDATE']);
    expect(auth.permissionsFor('NUTRITION_EXPERT')).toEqual(['NUTRITION_REVIEW']);
    expect(auth.permissionsFor('CMS_EMPLOYEE')).toEqual(['PRODUCT_UPDATE']);
    expect(auth.permissionsFor('CUSTOMER')).toEqual([]);
    expect(auth.permissionsFor(null)).toEqual([]);
  });

  it('checks permissions (admins pass all, only experts review)', () => {
    auth.requireAll(user({ role: 'ADMIN' }), ['PRODUCT_UPDATE', 'NUTRITION_REVIEW']);
    auth.requireAny(user({ role: 'ADMIN' }), ['NUTRITION_REVIEW']);
    const employee = user({ role: 'CMS_EMPLOYEE', permissions: ['PRODUCT_UPDATE'] });
    auth.requireAll(employee, ['PRODUCT_UPDATE']);
    const e = expectApiError(() => auth.requireAll(employee, ['PRODUCT_UPDATE', 'NUTRITION_REVIEW']), 403);
    expect(e.message).toBe('Missing permissions: NUTRITION_REVIEW');
    expect(auth.isReviewer(user({ role: 'NUTRITION_EXPERT', permissions: ['NUTRITION_REVIEW'] }))).toBe(true);
    expect(auth.isReviewer(user({ role: 'SUPER_ADMIN', permissions: ['NUTRITION_REVIEW'] }))).toBe(false);
    expectApiError(() => auth.requireReviewer(user({ role: 'SUPER_ADMIN', permissions: ['NUTRITION_REVIEW'] })), 403);
  });

  it('derives per-purpose signing keys', () => {
    const photo = auth.signingKey('family-photo');
    expect(photo).toHaveLength(64);
    expect(photo).not.toBe(auth.signingKey('something-else'));
    expect(photo).not.toContain(SECRET);
  });
});

describe('PhotoUrls', () => {
  const NOW = 1800000000;
  const photos = new PhotoUrls(new NutritionAuth(config()), config());
  const link = (memberId: number, path: string) => {
    const url = photos.forMember(memberId, path, NOW) as string;
    expect(url.startsWith(`nutrition/photo/${memberId}?`)).toBe(true);
    const q = new URLSearchParams(url.split('?')[1]);
    return [q.get('exp') as string, q.get('sig') as string];
  };

  it('has no link without a photo', () => {
    expect(photos.forMember(7, null, NOW)).toBeNull();
    expect(photos.forMember(7, '', NOW)).toBeNull();
  });

  it('signs a rounded, expiring link', () => {
    const [exp, sig] = link(7, 'family/7/a.jpg');
    expect(photos.isValid(7, 'family/7/a.jpg', exp, sig, NOW)).toBe(true);
    expect(Number(exp)).toBeGreaterThanOrEqual(NOW + 3600);
    expect(Number(exp) % 600).toBe(0);
    expect(photos.isValid(7, 'family/7/a.jpg', exp, sig, Number(exp) + 1)).toBe(false);
    expect(photos.isValid(8, 'family/7/a.jpg', exp, sig, NOW)).toBe(false);
    expect(photos.isValid(7, 'family/7/b.jpg', exp, sig, NOW)).toBe(false);
    expect(photos.isValid(7, 'family/7/a.jpg', String(Number(exp) + 600), sig, NOW)).toBe(false);
  });

  it.each([
    ['abc', 'a'.repeat(64)],
    ['-1', 'a'.repeat(64)],
    [['1'], 'a'.repeat(64)],
    ['1800003600', null],
    ['1800003600', ['x']],
  ])('rejects junk %p / %p', (exp, sig) => {
    expect(photos.isValid(7, 'family/7/a.jpg', exp, sig, NOW)).toBe(false);
  });
});

describe('Dates', () => {
  it('uses the IST day', () => {
    expect(Dates.todayIst(gm(2026, 11, 13, 18, 29, 59))).toBe('2026-11-13');
    expect(Dates.todayIst(gm(2026, 11, 13, 18, 30, 0))).toBe('2026-11-14');
  });

  it.each([
    [3, 'DINNER'],
    [4, 'BREAKFAST'],
    [10, 'BREAKFAST'],
    [11, 'LUNCH'],
    [15, 'LUNCH'],
    [16, 'SNACKS'],
    [18, 'SNACKS'],
    [19, 'DINNER'],
    [23, 'DINNER'],
  ])('IST hour %i is %s', (hour, meal) => {
    expect(Dates.mealAt(gm(2026, 11, 13, hour) - 19800)).toBe(meal);
  });

  it('adds days and validates them', () => {
    expect(Dates.addDays('2026-11-30', 1)).toBe('2026-12-01');
    expect(Dates.addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(Dates.addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(Dates.isDay('2028-02-29')).toBe(true);
    for (const bad of ['2026-02-29', '2026-13-01', '13-11-2026', '2026-11-13\n', null]) expect(Dates.isDay(bad)).toBe(false);
  });

  it('computes ages', () => {
    expect(Dates.ageOn('1996-11-13', gm(2026, 11, 12, 12))).toBe(29);
    expect(Dates.ageOn('1996-11-13', gm(2026, 11, 13, 12))).toBe(30);
    const now = gm(2026, 11, 13, 6);
    for (const age of [1, 8, 30, 65]) {
      const dob = Dates.birthDateForAge(age, now);
      expect(Dates.ageOn(dob, now)).toBe(age);
      expect(Dates.ageOn(dob, now + 150 * 86400)).toBe(age);
    }
  });
});

describe('ProteinCalculator', () => {
  it('follows the age for adult/kid', () => {
    expect(PC.categoryForAge(18)).toBe('KID');
    expect(PC.categoryForAge(19)).toBe('ADULT');
    expect(PC.effectiveCategory('ADULT', 15)).toBe('KID');
    expect(PC.effectiveCategory('KID', 40)).toBe('ADULT');
    expect(PC.effectiveCategory('PREGNANT', 25)).toBe('PREGNANT');
  });

  it.each([
    ['ADULT', 30, 0.8],
    ['KID', 3, 1.05],
    ['KID', 4, 0.95],
    ['KID', 13, 0.95],
    ['KID', 14, 0.85],
    ['PREGNANT', 28, 1.1],
    ['LACTATING', 28, 1.3],
    ['BODYBUILDER', 25, 1.6],
  ])('%s age %i needs %d g/kg', (category, age, rate) => {
    expect(PC.proteinPerKg(category, age)).toBe(rate);
  });

  it('computes BMI, classes and plausibility', () => {
    expect(PC.bmi(70, 175)).toBe(22.86);
    expect(PC.healthyWeight(175)).toEqual({ min: 56.7, max: 76.3 });
    const classes: Array<[number, string]> = [
      [15.99, 'VERY_SEVERELY_UNDERWEIGHT'],
      [16.0, 'SEVERELY_UNDERWEIGHT'],
      [18.49, 'UNDERWEIGHT'],
      [18.5, 'NORMAL'],
      [24.99, 'NORMAL'],
      [25.0, 'OVERWEIGHT'],
      [30.0, 'OBESE_CLASS_I'],
      [35.0, 'OBESE_CLASS_II'],
      [40.0, 'OBESE_CLASS_III'],
    ];
    for (const [value, code] of classes) expect(PC.bmiClass(value)[0]).toBe(code);
    expect(PC.isPlausible(70, 175)).toBe(true);
    expect(PC.isPlausible(70, 17)).toBe(false);
  });

  it('calculates adults, children and bodybuilders', () => {
    const adult: any = PC.calculate({ category: 'ADULT', gender: 'MALE', age: 30, weightKg: 70, heightCm: 175 });
    expect([adult.category, adult.dailyProtein, adult.proteinPerKg, adult.bmi, adult.bmiCategoryCode, adult.bmiIsAdultScale, adult.bmiAdvisory]).toEqual([
      'ADULT',
      56,
      0.8,
      22.86,
      'NORMAL',
      true,
      null,
    ]);
    expect(adult.healthyWeightKg).toEqual({ min: 56.7, max: 76.3 });
    const kid: any = PC.calculate({ category: 'KID', gender: 'FEMALE', age: 10, weightKg: 30, heightCm: 138 });
    expect(kid.dailyProtein).toBe(29);
    expect([kid.bmiCategory, kid.bmiCategoryCode, kid.healthyWeightKg, kid.bmiMessage, kid.bmiIsAdultScale]).toEqual([null, null, null, null, false]);
    expect(kid.bmiAdvisory).not.toBeNull();
    const lifter: any = PC.calculate({ category: 'BODYBUILDER', gender: 'MALE', age: 25, weightKg: 90, heightCm: 175 });
    expect(lifter.dailyProtein).toBe(144);
    expect(lifter.bmiCategoryCode).toBe('OVERWEIGHT');
    expect(lifter.bmiMessage).toContain('muscular');
  });

  it('explains when the age changes the category', () => {
    const r: any = PC.forCalculator({ age: 15, lifeStage: 'NONE', gender: 'MALE', weightKg: 50, heightCm: 165, requestedCategory: 'ADULT' } as any);
    expect(r.category).toBe('KID');
    expect(r.categoryAdjusted).toBe(true);
    expect(r.notice).toBe('Age 15 uses the rate for teens (0.85 g/kg).');
    expect(r.canSaveToProfile).toBe(true);
    expect(r).not.toHaveProperty('lifeStage');
    const same: any = PC.forCalculator({ age: 30, lifeStage: 'NONE', gender: null, weightKg: 60, heightCm: 160, requestedCategory: 'ADULT' } as any);
    expect([same.categoryAdjusted, same.notice, same.canSaveToProfile]).toEqual([false, null, false]);
  });

  it('reports person problems and saved categories', () => {
    const codes = (p: Array<{ code: string }>) => p.map((x) => x.code);
    expect(PC.personProblems(30, 'FEMALE', 'PREGNANT', 60, 160)).toEqual([]);
    expect(PC.personProblems(null, null, null, null, null)).toEqual([]);
    expect(codes(PC.personProblems(12, 'FEMALE', 'PREGNANT', null, null))).toEqual(['CATEGORY_AGE']);
    expect(codes(PC.personProblems(30, 'MALE', 'LACTATING', null, null))).toEqual(['CATEGORY_GENDER']);
    expect(codes(PC.personProblems(30, 'MALE', 'NONE', 70, 17))).toEqual(['UNLIKELY_BMI']);
    const both = PC.personProblems(12, 'MALE', 'PREGNANT', null, null);
    expect(codes(both)).toEqual(['CATEGORY_AGE', 'CATEGORY_GENDER']);
    expect(both[0].message).toBe('Pregnant needs age 14 or older.');
    expect(PC.categoryOf('LACTATING', 30)).toBe('LACTATING');
    expect(PC.categoryOf('NONE', 30)).toBe('ADULT');
    expect(PC.categoryOf(null, 8)).toBe('KID');
    expect(PC.categoryOf(null, null)).toBeNull();
  });
});

describe('NutriScore', () => {
  it.each([
    [-1, false, 'A'],
    [0, false, 'A'],
    [1, false, 'B'],
    [2, false, 'B'],
    [3, false, 'C'],
    [10, false, 'C'],
    [11, false, 'D'],
    [18, false, 'D'],
    [19, false, 'E'],
    [-6, true, 'A'],
    [-5, true, 'B'],
  ])('score %i (fats %s) is %s', (score, fats, grade) => {
    expect(NutriScore.grade(score, fats)).toBe(grade);
  });

  it('scores foods', () => {
    expect(NutriScore.saltGrams(1000)).toBe(2.5);
    expect(NutriScore.saltGrams(0)).toBe(0);
    const base: any = { calories: 100, protein: 5, sugar: 1, saturatedFat: 1, sodium: 100 };
    for (const missing of ['sugar', 'saturatedFat', 'sodium']) {
      const input = { ...base };
      delete input[missing];
      expect(NutriScore.calculate(input)).toBeNull();
    }
    expect(NutriScore.calculate({ calories: 0, protein: 0, sugar: 0, saturatedFat: 0, sodium: 0 } as any)).toEqual({ grade: 'A', points: 0, negative: 0, positive: 0 });
    const junk: any = { calories: 500, protein: 20, sugar: 50, saturatedFat: 10, sodium: 1000 };
    const r = NutriScore.calculate(junk) as any;
    expect([r.negative, r.positive, r.grade]).toEqual([41, 0, 'E']);
    const cheese = NutriScore.calculate({ ...junk, cheese: true }) as any;
    expect([cheese.positive, cheese.points]).toEqual([7, 34]);
    const meat: any = { calories: 150, protein: 20, sugar: 0, saturatedFat: 2, sodium: 100 };
    const chicken = NutriScore.calculate(meat) as any;
    expect([chicken.negative, chicken.positive, chicken.grade]).toEqual([3, 7, 'A']);
    const mutton = NutriScore.calculate({ ...meat, redMeat: true }) as any;
    expect([mutton.positive, mutton.points, mutton.grade]).toEqual([2, 1, 'B']);
    const fibre = NutriScore.calculate({ calories: 0, protein: 0, sugar: 0, saturatedFat: 0, sodium: 0, fiber: 8, fruitVegLegumePct: 90 } as any) as any;
    expect([fibre.positive, fibre.points]).toEqual([10, -10]);
  });

  it('detects sweeteners', () => {
    expect(NutriScore.hasSweeteners(['INS 955'], null)).toBe(true);
    expect(NutriScore.hasSweeteners([], 'Water, stevia extract')).toBe(true);
    expect(NutriScore.hasSweeteners(['INS 330'], 'Water, sugar, lemon')).toBe(false);
  });
});

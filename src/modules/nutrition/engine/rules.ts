import { COMPARED_FIELDS, CONFLICT_RATIO, NAME_SEARCH_ORDER, RULES as IDENTITY_RULES, SOURCE_PRIORITY } from '../sources/identity-merge';
import * as Additives from './additives';
import * as FoodCategory from './food-category';
import * as HealthScore from './health-score';
import * as Micronutrients from './micronutrients';

/**
 * Every rule the EatProtein Score uses, read from the engine constants, with
 * its reference (Engine/Rules.php). Read-only: rules change in code.
 */
export function references() {
  return [
    {
      code: 'WHO_HEALTHY_DIET',
      name: 'WHO Healthy diet fact sheet; WHO sugars (2015) and sodium (2012) guidelines',
      usedFor: 'Limit free sugars, sodium, saturated and trans fat; eat more fruit, vegetables, legumes, nuts and whole grains',
    },
    {
      code: 'WHO_FREE_SUGARS',
      name: 'WHO Guideline: Sugars intake for adults and children (2015)',
      usedFor: 'Sugar in fruit and vegetable juice is free sugar, even freshly pressed with nothing added',
    },
    { code: 'WHO_IARC_PROCESSED_MEAT', name: 'WHO / IARC Monographs Vol. 114 (2015)', usedFor: 'Processed meat capped at Limit' },
    {
      code: 'ICMR_NIN_RDA_2020',
      name: 'ICMR-NIN Nutrient Requirements for Indians (2020)',
      usedFor: `Micronutrient %RDA and the ${HealthScore.REFERENCE_DAILY_PROTEIN_G} g reference daily protein`,
    },
    {
      code: 'ICMR_NIN_DGI_2024',
      name: 'ICMR-NIN Dietary Guidelines for Indians (2024), "My Plate for the Day"',
      usedFor: 'Food groups that earn points (vegetables, fruit, pulses, whole grains, milk/curd, eggs, nuts); refined grains flagged (whole grains and millets preferred)',
    },
    {
      code: 'EP_INDIAN_RECIPES',
      name: 'EatProtein standard Indian recipes, calculated from IFCT 2017 (INDB method)',
      usedFor: 'Restaurant and home dishes: raw ingredients in grams, divided by the cooked weight; checked by an admin before customers see a grade',
    },
    {
      code: 'FSSAI_HFSS',
      name: 'FSSAI HFSS definition (Labelling and Display Amendment, 2022 draft)',
      usedFor: 'Packaged food is HFSS when energy from total sugar > 10%, energy from saturated fat > 10% or sodium > 1 mg/kcal',
    },
    {
      code: 'FSSAI_LABELLING_2020',
      name: 'FSSAI (Labelling and Display) Regulations 2020; Claims Regulations 2018',
      usedFor: '"Source of" (15% RDA) and "high in fibre" thresholds; trans-fat-free limit (0.2 g / 100 g)',
    },
    {
      code: 'UK_FSA_FOP',
      name: 'UK FSA front-of-pack guidance (2016)',
      usedFor: 'Low / high thresholds for fat, saturated fat, sugar and salt (India has no final front-of-pack thresholds yet)',
    },
    {
      code: 'NUTRI_SCORE_2023',
      name: 'Nutri-Score algorithm update (2023)',
      usedFor: 'Nutri-Score grade; saturated fat as a share of total fat for oils, nuts and seeds',
    },
    { code: 'NOVA', name: 'NOVA food classification (Monteiro et al.)', usedFor: 'Processing points and the ultra-processed cap' },
    { code: 'FAO_WHO_PDCAAS', name: 'FAO/WHO protein quality (PDCAAS)', usedFor: 'Protein quality by protein source' },
  ];
}

export function scoring() {
  const w = HealthScore.WEIGHTS;
  const limits = HealthScore.LIMITS;
  const mds = HealthScore.MDS_POINTS;
  const satRatio = FoodCategory.SAT_FAT_RATIO;
  const novaPoints = Object.entries(HealthScore.NOVA_POINTS).map(([group, points]) => ({
    group: Number(group),
    label: Additives.NOVA_LABELS[Number(group)],
    points,
  }));
  const categories = FoodCategory.ALL.map((code) => ({ code, name: FoodCategory.NAMES[code], ...FoodCategory.rules()[code] }));
  const micronutrients = Object.entries(Micronutrients.ALL).map(([code, m]) => ({ code, ...m }));
  return {
    scoreVersion: HealthScore.SCORE_VERSION,
    status: 'Proposed: thresholds need review by a qualified nutrition professional before launch',
    references: references(),
    weights: w,
    grades: HealthScore.GRADES.map((g) => ({ grade: g.grade, min: g.min, label: g.label, verdict: g.verdict })),
    components: [
      { code: 'PROTEIN_DENSITY', max: w.proteinDensity, rule: `Full points at ${HealthScore.FULL_DENSITY} g protein per 100 kcal`, reference: null },
      {
        code: 'PROTEIN_QUALITY',
        max: w.proteinQuality,
        rule: `PDCAAS of the protein source; only when at least ${HealthScore.PROTEIN_SOURCE_ENERGY_PCT}% of energy is protein`,
        reference: 'FAO_WHO_PDCAAS',
      },
      {
        code: 'FIBER',
        max: w.fiber,
        rule: `Full points at ${HealthScore.FULL_FIBER.per100g} g per 100 g or ${HealthScore.FULL_FIBER.per100kcal} g per 100 kcal`,
        reference: 'FSSAI_LABELLING_2020',
      },
      {
        code: 'MICRONUTRIENTS',
        max: w.micronutrients,
        rule: `Sum of %RDA (each capped at 100%), per 100 g or 100 kcal; full points at ${HealthScore.FULL_MICRO_PCT}%`,
        reference: 'ICMR_NIN_RDA_2020',
      },
      { code: 'PROCESSING', max: w.processing, rule: 'Points by NOVA group', reference: 'NOVA' },
      {
        code: 'FOOD_GROUP',
        max: 25,
        rule: `Points by food category, reduced by processing; fruit or vegetable juice gets ${HealthScore.JUICE_GROUP_FACTOR * 100}%`,
        reference: 'ICMR_NIN_DGI_2024',
      },
      {
        code: 'FAT_QUALITY',
        max: w.fatQuality,
        rule: `Oils and fats only: falls as saturated fat goes from ${satRatio[0]}% to ${satRatio[1]}% of total fat`,
        reference: 'NUTRI_SCORE_2023',
      },
      {
        code: 'SUGAR',
        max: -w.sugar,
        rule: 'Added sugar (or total sugar in processed food and in any juice), low → high threshold',
        reference: 'WHO_FREE_SUGARS',
      },
      { code: 'SODIUM', max: -w.sodium, rule: 'Salt, low → high threshold', reference: 'UK_FSA_FOP' },
      { code: 'SATURATED_FAT', max: -w.saturatedFat, rule: 'Low threshold → 2× high threshold (category rules may differ)', reference: 'UK_FSA_FOP' },
      { code: 'ADDITIVES', max: -w.additives, rule: 'High concern −5, moderate −2 each', reference: null },
    ],
    trafficLights: HealthScore.TRAFFIC_LIGHTS,
    novaPoints,
    limits: [
      { code: 'TRANS_FAT', rule: `More than ${limits.transFatLimit} g trans fat per 100 g`, maxScore: limits.transFatMaxScore, reference: 'FSSAI_LABELLING_2020' },
      { code: 'HIGH_CONCERN_ADDITIVE', rule: 'Contains a high-concern additive', maxScore: limits.highConcernAdditiveMaxScore, reference: null },
      { code: 'ULTRA_PROCESSED', rule: 'NOVA 4', maxScore: limits.ultraProcessedMaxScore, reference: 'NOVA' },
      {
        code: 'FSSAI_HFSS',
        rule: `Packaged food meeting one HFSS criterion; two or more: ${limits.hfssManyMaxScore}. Saturated fat not counted for dairy, nuts, seeds and oils; only added sugar for dairy, fruit and vegetables`,
        maxScore: limits.hfssOneMaxScore,
        reference: 'FSSAI_HFSS',
      },
      { code: 'WHOLE_FOOD', rule: 'Unprocessed food with nothing to limit', minScore: limits.wholeFoodFloor, reference: null },
      {
        code: 'COOKING_FAT',
        rule: `Ghee, butter and oils are judged by fat quality and amount: oils with saturated fat up to ${HealthScore.COOKING_FAT.unsaturatedMaxSatPct}% of the fat are at least Good (${HealthScore.COOKING_FAT.unsaturatedFloor}); ghee, butter, coconut and palm oil at least Moderate (${HealthScore.COOKING_FAT.saturatedFloor}); hydrogenated fat gets no floor. Advice: 20–30 g visible fat a day in all`,
        minScore: HealthScore.COOKING_FAT.saturatedFloor,
        reference: 'ICMR_NIN_DGI_2024',
      },
      {
        code: 'WITHIN_LIMITS',
        rule: 'Crosses no FSSAI HFSS, WHO SEARO, trans fat or high-concern additive limit (or only one): never Limit',
        minScore: limits.withinLimitsFloor,
        reference: 'ICMR_NIN_DGI_2024',
      },
    ],
    categories,
    proteinSources: HealthScore.PROTEIN_SOURCES,
    micronutrients,
    sourceOfRdaPct: Micronutrients.SOURCE_OF_RDA_PCT,
    nextVersion: {
      scoreVersion: HealthScore.NEXT_SCORE_VERSION,
      status: 'Proposed: awaiting nutrition team approval; live grades still use the current version',
      changes: [
        {
          code: 'MICRONUTRIENTS',
          max: mds.max,
          rule:
            `Micronutrient Density Score over ${Micronutrients.MDS_NUTRIENTS.length} vitamins and minerals: per nutrient, the average of ` +
            `% daily need per 100 g and per 100 kcal (energy floor ${Micronutrients.MDS_KCAL_FLOOR} kcal), each capped at 100%; ` +
            `full points at ${mds.full}. Missing nutrients add nothing; at most ${mds.partialMax} points ` +
            `while fewer than ${mds.minKnown} are known; juice counts ${HealthScore.JUICE_MDS_FACTOR * 100}%`,
          reference: 'ICMR_NIN_RDA_2020',
        },
      ],
    },
    dataSources: {
      searchOrder: ['BARCODE', ...NAME_SEARCH_ORDER],
      identityRules: IDENTITY_RULES,
      customerGradeNeeds: 'VERIFIED',
      priority: SOURCE_PRIORITY,
      conflictRatio: CONFLICT_RATIO,
      comparedFields: COMPARED_FIELDS,
    },
  };
}

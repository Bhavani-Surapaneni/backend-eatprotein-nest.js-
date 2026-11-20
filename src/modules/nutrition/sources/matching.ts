import { unique } from '../core/js';

/**
 * Name matching between catalog products and external database entries
 * (Sources/Matching.php).
 */
export const AUTO_APPLY_CONFIDENCE = 0.8;
export const MIN_SUGGEST_CONFIDENCE = 0.5;

/** Indian food words → the English words reference databases use (empty = drop). */
const SYNONYMS: Array<[string, string[]]> = [
  ['moong', ['mung']],
  ['green gram', ['mung']],
  ['toor', ['pigeon', 'pea']],
  ['arhar', ['pigeon', 'pea']],
  ['tuvar', ['pigeon', 'pea']],
  ['chana', ['chickpea']],
  ['chole', ['chickpea']],
  ['kabuli', ['chickpea']],
  ['bengal gram', ['chickpea']],
  ['rajma', ['kidney', 'bean']],
  ['masoor', ['lentil']],
  ['urad', ['mungo']],
  ['dal', []],
  ['daal', []],
  ['dhal', []],
  ['dahi', ['yogurt']],
  ['curd', ['yogurt']],
  ['atta', ['whole', 'wheat', 'flour']],
  ['maida', ['wheat', 'flour', 'white']],
  ['besan', ['chickpea', 'flour']],
  ['sooji', ['semolina']],
  ['suji', ['semolina']],
  ['rava', ['semolina']],
  ['poha', ['rice', 'flake']],
  ['aloo', ['potato']],
  ['palak', ['spinach']],
  ['bhindi', ['okra']],
  ['ladies finger', ['okra']],
  ['gobi', ['cauliflower']],
  ['baingan', ['eggplant']],
  ['brinjal', ['eggplant']],
  ['methi', ['fenugreek']],
  ['capsicum', ['pepper', 'sweet']],
  ['dhaniya', ['coriander']],
  ['pudina', ['mint']],
  ['karela', ['bitter', 'melon']],
  ['anda', ['egg']],
  ['kodi', ['chicken']],
  ['murgh', ['chicken']],
  ['mutton', ['lamb']],
  ['keema', ['ground']],
  ['prawn', ['shrimp']],
  ['badam', ['almond']],
  ['kaju', ['cashew']],
  ['pista', ['pistachio']],
  ['akhrot', ['walnut']],
  ['kismis', ['raisin']],
  ['jowar', ['sorghum']],
  ['bajra', ['millet']],
  ['ragi', ['millet']],
  ['beetroot', ['beet']],
  ['pine apple', ['pineapple']],
  ['muskmelon', ['cantaloupe']],
  ['sapota', ['sapodilla']],
  ['chikoo', ['sapodilla']],
  ['khajur', ['date']],
  ['kharjura', ['date']],
  ['karjura', ['date']],
  ['amla', ['gooseberry']],
  ['lauki', ['gourd']],
  ['bottle gourd', ['gourd']],
  ['kheera', ['cucumber']],
  ['tamatar', ['tomato']],
  ['gajar', ['carrot']],
];
const SYNONYM_MAP = new Map(SYNONYMS);

const STOPWORDS = new Set([
  'and', 'with', 'of', 'the', 'in', 'a', 'an', 'for', 'or', 'only',
  'fresh', 'premium', 'pack', 'combo', 'special', 'best', 'quality', 'organic',
  'boneless', 'skinless', 'medium', 'small', 'large', 'big', 'mini', 'pure',
  'natural', 'homemade', 'home', 'made', 'style', 'desi', 'farm', 'india', 'indian',
]);

const PHRASES_TO_DROP = [/curry\s+cut/g, /with\s+skin/g];
const QUANTITY = /\b\d+(\.\d+)?\s*(g|gm|gms|gram|grams|kg|ml|l|ltr|litre|pcs?|pieces?|nos?|pack)\b/g;

/** "Moong Dal (పెసరపప్పు) 500g" → "moong dal" */
export function cleanName(name: string): string {
  let text = name.split('\n')[0];
  text = text.replace(/\([^)]*[\u0080-\u{10FFFF}][^)]*\)/gu, ' ');
  text = text.replace(/[\u0080-\u{10FFFF}]+/gu, ' ');
  text = text.toLowerCase();
  for (const re of PHRASES_TO_DROP) text = text.replace(re, ' ');
  text = text.replace(QUANTITY, ' ');
  text = text.replace(/[^a-z0-9]+/g, ' ');
  text = text.replace(/\s+/g, ' ');
  return text.trim();
}

function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

/** Meaningful words, singular, with Indian terms translated. */
export function tokens(text: string, translate = true): string[] {
  let clean = cleanName(text);
  const out: string[] = [];
  if (translate) {
    for (const [phrase, words] of SYNONYMS) {
      if (phrase.includes(' ')) {
        const pos = clean.indexOf(phrase);
        if (pos !== -1) {
          clean = `${clean.slice(0, pos)} ${clean.slice(pos + phrase.length)}`;
          out.push(...words);
        }
      }
    }
  }
  for (const word of clean.split(' ')) {
    if (word === '' || STOPWORDS.has(word)) continue;
    const w = singular(word);
    if (translate && SYNONYM_MAP.has(w)) out.push(...(SYNONYM_MAP.get(w) as string[]));
    else if (translate && SYNONYM_MAP.has(word)) out.push(...(SYNONYM_MAP.get(word) as string[]));
    else out.push(w);
  }
  return unique(out);
}

export const searchQuery = (name: string): string => tokens(name).join(' ');

/** 0–1 match: mostly coverage of the product's words, a little the entry's specificity. */
export function score(productName: string, candidateName: string, candidateBrand: string | null = null): number {
  const q = tokens(productName);
  const c = tokens(`${candidateName} ${candidateBrand ?? ''}`);
  if (!q.length || !c.length) return 0;
  const hits = q.filter((t) => c.includes(t)).length;
  const coverage = hits / q.length;
  const precision = hits / c.length;
  return Math.round(coverage * (0.8 + 0.2 * precision) * 100) / 100;
}

/** Groceries prefer raw entries, dishes cooked ones. */
export function preparationBonus(candidateName: string, isDish: boolean): number {
  const raw = /\braw\b/i.test(candidateName);
  const cooked = /\b(cooked|boiled|fried|roasted|baked|stewed|grilled)\b/i.test(candidateName);
  if (isDish) return cooked ? 0.02 : raw ? -0.05 : 0;
  return raw ? 0.03 : cooked ? -0.05 : 0;
}

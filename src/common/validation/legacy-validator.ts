import { Injectable } from '@nestjs/common';
import { Db } from '../database/db.service';
import { UploadedFile } from '../http/legacy-request';

/** One field's rules and custom messages, as in app/Config/Validation.php. */
interface FieldRules {
  rules: string;
  errors?: Record<string, string>;
}

type RuleSet = Record<string, FieldRules>;

/**
 * The rule sets from app/Config/Validation.php that the controllers use
 * (`validateRequest($input, 'signup')`). Messages are copied as they are,
 * including the keys that never match a rule (CodeIgniter then falls back to
 * its default message).
 */
export const RULE_SETS: Record<string, RuleSet> = {
  signup: {
    name: { rules: 'required|min_length[2]', errors: { required: 'Invalid User Name.', min_length: 'Name is too short' } },
    password: { rules: 'required|min_length[6]', errors: { password: 'Please check the Password field. It does not appear to be valid.' } },
    email: {
      rules: 'required|min_length[6]|max_length[50]|valid_email|is_unique[user.email]',
      errors: { is_unique: 'Sorry. That email has already been taken. Please choose another.', valid_email: 'Invalid eMail ID' },
    },
    phone: {
      rules: 'required|min_length[10]|max_length[10]|is_unique[user.phone]',
      errors: {
        required: 'Invalid Phone.',
        min_length: 'Phone Number is too short',
        is_unique: 'Sorry. That mobile has already been taken. Please choose another.',
      },
    },
    role_id: { rules: 'required', errors: { valid_email: 'Role not assigned.' } },
    status: { rules: 'required', errors: { valid_email: 'Please check the Email field. It does not appear to be valid.' } },
  },
  banner: {
    name: { rules: 'required|min_length[2]|is_unique[banner.name]', errors: { required: 'Invalid  Name.', min_length: 'Name is too short' } },
    description: { rules: 'required|min_length[10]', errors: { description: 'Min. Lenght 10.' } },
  },
  productRules: {
    name: {
      rules: 'required|min_length[2]|is_unique[product_nutrition.product_name]',
      errors: { required: 'Invalid Name.', min_length: 'Name is too short', is_unique: 'Name Not Available. Try Other.' },
    },
  },
  serviceCat: {
    name: {
      rules: 'required|min_length[2]|is_unique[p_service_category.name]',
      errors: { required: 'Invalid User Name.', min_length: 'Name is too short', is_unique: 'Name Not Available. Try Other.' },
    },
    description: { rules: 'required|min_length[10]', errors: { description: 'Min. Lenght 10.' } },
    serviceId: { rules: 'required', errors: { required: 'Invalid  Service Id.' } },
  },
  userAddress: {
    userId: { rules: 'required', errors: { required: 'Invalid UserId.' } },
    area: { rules: 'required', errors: { required: 'Invalid Area' } },
    location: { rules: 'required', errors: { required: 'Invalid location.' } },
    city: { rules: 'required', errors: { required: 'Invalid City.' } },
    state: { rules: 'required', errors: { required: 'Invalid State.' } },
    pincode: { rules: 'required|min_length[6]', errors: { description: 'Min. Lenght 6.' } },
    address: { rules: 'required', errors: { description: 'Min. Lenght 10.' } },
  },
  login: {
    username: { rules: 'required', errors: { required: 'Invalid User Name.' } },
    password: { rules: 'required', errors: { password: 'Please check the Password field. It does not appear to be valid.' } },
  },
  mobile: {
    username: { rules: 'required', errors: { required: 'Invalid Username.' } },
  },
  city: {
    name: {
      rules: 'required|min_length[2]|is_unique[city.name]',
      errors: {
        is_unique: 'Sorry. That Name has already been taken. Please choose another.',
        required: 'Invalid  Name.',
        min_length: 'Name is too short',
      },
    },
    countryId: { rules: 'required', errors: { required: 'Invalid  Entry.' } },
    stateId: { rules: 'required', errors: { required: 'Invalid  Entry.' } },
    latitude: { rules: 'required', errors: { required: 'Invalid  Entry.' } },
    longitude: { rules: 'required', errors: { required: 'Invalid  Entry.' } },
  },
};

const DEFAULT_MESSAGES: Record<string, string> = {
  required: 'The {field} field is required.',
  min_length: 'The {field} field must be at least {param} characters in length.',
  max_length: 'The {field} field cannot exceed {param} characters in length.',
  valid_email: 'The {field} field must contain a valid email address.',
  is_unique: 'The {field} field must contain a unique value.',
  numeric: 'The {field} field must contain only numbers.',
  uploaded: '{field} is not a valid uploaded file.',
  max_size: '{field} is too large of a file.',
  is_image: '{field} is not a valid, uploaded image file.',
  mime_in: '{field} does not have a valid mime type.',
};

function asString(value: unknown): string {
  if (value === null || value === undefined || value === false) return '';
  if (value === true) return '1';
  return String(value);
}

function parseRule(rule: string): { name: string; param?: string } {
  const match = /^([a-z_]+)(?:\[(.*)\])?$/.exec(rule.trim());
  return match ? { name: match[1], param: match[2] } : { name: rule.trim() };
}

/** CodeIgniter 4.1 validation for the legacy rule sets and the upload rules. */
@Injectable()
export class LegacyValidator {
  constructor(private readonly db: Db) {}

  /**
   * `validateRequest($input, 'ruleSet')`: field → message for each failing field.
   * Valid input gives {}. PHP returned [] (which empty() treats as empty), so
   * callers must test Object.keys(errors).length, not empty(errors).
   */
  async validate(input: Record<string, any> | null, ruleSet: string): Promise<Record<string, string>> {
    const rules = RULE_SETS[ruleSet];
    if (!rules) throw new Error(`Unknown validation rule set: ${ruleSet}`);
    const data = input ?? {};
    const errors: Record<string, string> = {};
    for (const [field, def] of Object.entries(rules)) {
      const message = await this.checkField(field, data[field], def);
      if (message !== null) errors[field] = message;
    }
    return errors;
  }

  private async checkField(field: string, value: unknown, def: FieldRules): Promise<string | null> {
    const list = def.rules.split('|').map(parseRule);
    const isRequired = list.some((r) => r.name === 'required');
    const str = asString(value);
    if (!isRequired && (value === null || value === undefined || str === '')) return null;
    for (const { name, param } of list) {
      let ok = true;
      switch (name) {
        case 'required':
          ok = Array.isArray(value) ? value.length > 0 : str.trim() !== '';
          break;
        case 'min_length':
          ok = [...str].length >= Number(param);
          break;
        case 'max_length':
          ok = [...str].length <= Number(param);
          break;
        case 'valid_email':
          ok = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(str);
          break;
        case 'numeric':
          ok = /^[-+]?[0-9]*\.?[0-9]+$/.test(str);
          break;
        case 'is_unique': {
          const [tableField, ignoreField, ignoreValue] = String(param).split(',');
          const [table, column] = tableField.split('.');
          const qb = this.db.table(table).select(column).where(column, str).limit(1);
          if (ignoreField && ignoreValue !== undefined) qb.whereNot(ignoreField, ignoreValue);
          const rows = await qb;
          ok = rows.length === 0;
          break;
        }
        default:
          throw new Error(`Unsupported validation rule: ${name}`);
      }
      if (!ok) {
        const template = def.errors?.[name] ?? DEFAULT_MESSAGES[name] ?? `The ${field} field is invalid.`;
        return template.replace('{field}', field).replace('{param}', param ?? '');
      }
    }
    return null;
  }

  /**
   * `$this->validate(['file' => ['uploaded[file]', 'mime_in[file,...]', 'max_size[file,KB]', 'is_image[file]']])`:
   * true when every rule passes.
   */
  validateUpload(file: UploadedFile | null, rules: { mimeIn?: string[]; maxSizeKb?: number; isImage?: boolean; required?: boolean }): boolean {
    if (!file) return rules.required === false;
    if (file.size === 0) return false;
    if (rules.maxSizeKb !== undefined && file.size / 1024 > rules.maxSizeKb) return false;
    const mime = sniffMime(file);
    if (rules.mimeIn && !rules.mimeIn.includes(mime)) return false;
    if (rules.isImage && !mime.startsWith('image/')) return false;
    return true;
  }
}

/** The file's real type from its first bytes (CodeIgniter uses finfo, not the client's Content-Type). */
export function sniffMime(file: UploadedFile): string {
  const b = file.buffer;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length >= 6 && (b.subarray(0, 6).toString('ascii') === 'GIF87a' || b.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif';
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (b.length >= 4 && b.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf';
  return file.mimetype || 'application/octet-stream';
}

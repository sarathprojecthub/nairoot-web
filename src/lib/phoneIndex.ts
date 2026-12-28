export const INVALID_PHONE_ERROR_CODE = 'phone/invalid-indian-mobile';
export const INVALID_PHONE_MESSAGE = 'Enter a valid 10-digit Indian mobile number.';

export interface NormalizedPhone {
  phone: string;
  phoneKey: string;
  countryCode: '+91';
}

export class PhoneIndexError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'PhoneIndexError';
    this.code = code;
  }
}

export function normalizeIndianPhone(input: string): NormalizedPhone {
  const compact = input.trim().replace(/[\s\-().]/g, '');
  const digits = compact.startsWith('+') ? compact.slice(1) : compact;

  let nationalNumber = '';
  if (/^[6-9]\d{9}$/.test(digits)) {
    nationalNumber = digits;
  } else if (/^91[6-9]\d{9}$/.test(digits)) {
    nationalNumber = digits.slice(2);
  }

  if (!nationalNumber) {
    throw new PhoneIndexError(INVALID_PHONE_ERROR_CODE, INVALID_PHONE_MESSAGE);
  }

  return {
    phone: `+91${nationalNumber}`,
    phoneKey: `91${nationalNumber}`,
    countryCode: '+91',
  };
}

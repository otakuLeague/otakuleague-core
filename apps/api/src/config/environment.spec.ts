import { redactText } from '@otakuleague/shared-types';
import { describe, expect, it } from 'vitest';
import { isInsideRepo, validateEnvironment } from './environment';

const FAKE_AUTH_HMAC_KEY = 'fake-auth-hmac-key-'.padEnd(64, '0');

// With AUTH_HMAC_KEY, so the same variables also boot when a test switches NODE_ENV to production.
const VALID_ENVIRONMENT = {
  NODE_ENV: 'development',
  PORT: '3001',
  DATABASE_URL: 'postgresql://user:s3cret-password@127.0.0.1:5432/otakuleague',
  AUTH_HMAC_KEY: FAKE_AUTH_HMAC_KEY,
};

function validationMessage(config: Record<string, unknown>): string {
  try {
    validateEnvironment(config);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error('expected validateEnvironment to throw');
}

describe('validateEnvironment', () => {
  it('accepts a complete environment and converts PORT to a number', () => {
    const environment = validateEnvironment(VALID_ENVIRONMENT);

    expect(environment.NODE_ENV).toBe('development');
    expect(environment.PORT).toBe(3001);
    expect(environment.DATABASE_URL).toBe(VALID_ENVIRONMENT.DATABASE_URL);
  });

  it('defaults PORT to 3001 when it is not set', () => {
    const { NODE_ENV, DATABASE_URL } = VALID_ENVIRONMENT;

    expect(validateEnvironment({ NODE_ENV, DATABASE_URL }).PORT).toBe(3001);
  });

  it.each([
    'postgresql://user:pw@otaku_db:5432/otakuleague',
    'postgresql:///otakuleague?host=/var/run/postgresql',
    'postgresql://localhost/otakuleague',
  ])('accepts the valid connection string %s', (databaseUrl) => {
    expect(
      validateEnvironment({ ...VALID_ENVIRONMENT, DATABASE_URL: databaseUrl })
        .DATABASE_URL,
    ).toBe(databaseUrl);
  });

  it('defaults PORT to 3001 when it is empty (PORT= in .env)', () => {
    expect(validateEnvironment({ ...VALID_ENVIRONMENT, PORT: '' }).PORT).toBe(
      3001,
    );
  });

  it('accepts the postgres:// scheme and a host without a TLD', () => {
    const environment = validateEnvironment({
      ...VALID_ENVIRONMENT,
      DATABASE_URL: 'postgres://user:pw@db:5432/otakuleague',
    });

    expect(environment.DATABASE_URL).toBe(
      'postgres://user:pw@db:5432/otakuleague',
    );
  });

  it('accepts every allowed NODE_ENV', () => {
    for (const nodeEnv of ['development', 'test', 'production']) {
      expect(
        validateEnvironment({ ...VALID_ENVIRONMENT, NODE_ENV: nodeEnv })
          .NODE_ENV,
      ).toBe(nodeEnv);
    }
  });

  it('lists every problem in one message when everything is missing', () => {
    expect(validationMessage({})).toBe(
      [
        'Invalid environment configuration:',
        '  - NODE_ENV is missing',
        '  - DATABASE_URL is missing',
      ].join('\n'),
    );
  });

  it('treats an empty variable (KEY= in .env) as missing', () => {
    expect(
      validationMessage({ ...VALID_ENVIRONMENT, DATABASE_URL: '' }),
    ).toContain('DATABASE_URL is missing');
  });

  it.each([
    ['abc', 'PORT must be an integer'],
    ['30.5', 'PORT must be an integer'],
    ['0', 'PORT must be at least 1'],
    ['65536', 'PORT must be at most 65535'],
  ])('rejects PORT=%s with "%s"', (port, expected) => {
    const message = validationMessage({ ...VALID_ENVIRONMENT, PORT: port });

    expect(message).toContain(expected);
    expect(message.match(/PORT/g)).toHaveLength(1);
  });

  it.each(['1', '65535'])('accepts the PORT boundary %s', (port) => {
    expect(validateEnvironment({ ...VALID_ENVIRONMENT, PORT: port }).PORT).toBe(
      Number(port),
    );
  });

  it('rejects an unknown NODE_ENV', () => {
    expect(
      validationMessage({ ...VALID_ENVIRONMENT, NODE_ENV: 'staging' }),
    ).toContain('NODE_ENV must be one of: development, test, production');
  });

  it.each([
    'mysql://user:pw@127.0.0.1:3306/otakuleague',
    'not a url',
    '127.0.0.1:5432/otakuleague',
  ])('rejects DATABASE_URL=%s without echoing it', (databaseUrl) => {
    const message = validationMessage({
      ...VALID_ENVIRONMENT,
      DATABASE_URL: databaseUrl,
    });

    expect(message).toContain(
      'DATABASE_URL must be a postgres:// or postgresql:// URL',
    );
    expect(message).not.toContain(databaseUrl);
  });

  it('lists a DATABASE_URL with an options parameter (it would drop the UTC pin) without echoing it', () => {
    const databaseUrl = `${VALID_ENVIRONMENT.DATABASE_URL}?options=-c%20timezone%3DAsia%2FTokyo`;

    const message = validationMessage({ DATABASE_URL: databaseUrl });

    expect(message).toBe(
      [
        'Invalid environment configuration:',
        '  - NODE_ENV is missing',
        '  - DATABASE_URL must not set the `options` parameter: every pool pins the session time zone to UTC (OTA-200).',
      ].join('\n'),
    );
    expect(message).not.toContain('s3cret-password');
  });

  it('never puts the password in the message or the stack', () => {
    const secret = 's3cret-password';
    let caught: unknown;
    try {
      validateEnvironment({
        NODE_ENV: 'staging',
        PORT: 'x',
        DATABASE_URL: `ftp://user:${secret}@host/db`,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const error = caught as Error;
    expect(error.message).not.toContain(secret);
    expect(error.stack).not.toContain(secret);
    expect(error.stack).not.toContain('    at ');
  });

  it('leaves the Sentry variables unset when they are missing or empty', () => {
    const environment = validateEnvironment({
      ...VALID_ENVIRONMENT,
      SENTRY_DSN: '',
    });

    expect(environment.SENTRY_DSN).toBeUndefined();
    expect(environment.SENTRY_ENVIRONMENT).toBeUndefined();
    expect(environment.SENTRY_RELEASE).toBeUndefined();
  });

  it('accepts a Sentry DSN, environment and release', () => {
    const dsn = 'https://abc123@o42.ingest.sentry.io/4507';
    const environment = validateEnvironment({
      ...VALID_ENVIRONMENT,
      SENTRY_DSN: dsn,
      SENTRY_ENVIRONMENT: 'staging',
      SENTRY_RELEASE: '1f2e3d',
    });

    expect(environment.SENTRY_DSN).toBe(dsn);
    expect(environment.SENTRY_ENVIRONMENT).toBe('staging');
    expect(environment.SENTRY_RELEASE).toBe('1f2e3d');
  });

  it.each([
    'not a url',
    'https://o42.ingest.sentry.io/4507',
    'https://abc123@o42.ingest.sentry.io/',
    'ftp://abc123@o42.ingest.sentry.io/4507',
  ])('rejects an invalid SENTRY_DSN without echoing it: %s', (dsn) => {
    const message = validationMessage({
      ...VALID_ENVIRONMENT,
      SENTRY_DSN: dsn,
    });

    expect(message).toContain('SENTRY_DSN must be a Sentry DSN');
    expect(message).not.toContain(dsn);
  });
});

describe('validateEnvironment: internal API key (ADR 0019)', () => {
  const FAKE_KEY = 'fake-internal-api-key-'.padEnd(64, '0');
  const FAKE_PREVIOUS_KEY = 'fake-previous-api-key-'.padEnd(64, '0');

  const FAKE_PREVIEW_KEY = 'fake-preview-api-key-'.padEnd(64, '0');

  it('leaves every key variable unset when missing or empty (KEY= in .env)', () => {
    for (const config of [
      VALID_ENVIRONMENT,
      {
        ...VALID_ENVIRONMENT,
        INTERNAL_API_KEY: '',
        INTERNAL_API_KEY_PREVIOUS: '',
        INTERNAL_API_KEY_PREVIEW: '',
        INTERNAL_API_KEY_REQUIRED: '',
      },
    ]) {
      const environment = validateEnvironment(config);
      expect(environment.INTERNAL_API_KEY).toBeUndefined();
      expect(environment.INTERNAL_API_KEY_PREVIOUS).toBeUndefined();
      expect(environment.INTERNAL_API_KEY_PREVIEW).toBeUndefined();
      expect(environment.INTERNAL_API_KEY_REQUIRED).toBeUndefined();
    }
  });

  it('accepts a preview key next to the key and the previous key, or alone (inert)', () => {
    const withKeys = validateEnvironment({
      ...VALID_ENVIRONMENT,
      INTERNAL_API_KEY: FAKE_KEY,
      INTERNAL_API_KEY_PREVIOUS: FAKE_PREVIOUS_KEY,
      INTERNAL_API_KEY_PREVIEW: FAKE_PREVIEW_KEY,
    });
    const alone = validateEnvironment({
      ...VALID_ENVIRONMENT,
      INTERNAL_API_KEY_PREVIEW: FAKE_PREVIEW_KEY,
    });

    expect(withKeys.INTERNAL_API_KEY_PREVIEW).toBe(FAKE_PREVIEW_KEY);
    expect(alone.INTERNAL_API_KEY_PREVIEW).toBe(FAKE_PREVIEW_KEY);
  });

  it.each(['INTERNAL_API_KEY', 'INTERNAL_API_KEY_PREVIOUS'])(
    'refuses a preview key equal to %s, naming the variables but not the value',
    (variable) => {
      const message = validationMessage({
        ...VALID_ENVIRONMENT,
        INTERNAL_API_KEY: FAKE_KEY,
        INTERNAL_API_KEY_PREVIOUS: FAKE_PREVIOUS_KEY,
        INTERNAL_API_KEY_PREVIEW:
          variable === 'INTERNAL_API_KEY' ? FAKE_KEY : FAKE_PREVIOUS_KEY,
      });

      expect(message).toContain(
        'INTERNAL_API_KEY_PREVIEW is the same as INTERNAL_API_KEY or INTERNAL_API_KEY_PREVIOUS',
      );
      expect(message).not.toContain(FAKE_KEY);
      expect(message).not.toContain(FAKE_PREVIOUS_KEY);
      expect(redactText(message)).toBe(message);
    },
  );

  it.each<[string, Record<string, string>, string | null]>([
    [
      'true without a key',
      { INTERNAL_API_KEY_REQUIRED: 'true' },
      'INTERNAL_API_KEY_REQUIRED is true but INTERNAL_API_KEY is not set',
    ],
    [
      'true with only the preview key',
      {
        INTERNAL_API_KEY_REQUIRED: 'true',
        INTERNAL_API_KEY_PREVIEW: FAKE_PREVIEW_KEY,
      },
      'INTERNAL_API_KEY_REQUIRED is true but INTERNAL_API_KEY is not set',
    ],
    [
      'true with the key',
      { INTERNAL_API_KEY_REQUIRED: 'true', INTERNAL_API_KEY: FAKE_KEY },
      null,
    ],
    ['false without a key', { INTERNAL_API_KEY_REQUIRED: 'false' }, null],
    ['unset without a key', {}, null],
    [
      'yes',
      { INTERNAL_API_KEY_REQUIRED: 'yes' },
      'INTERNAL_API_KEY_REQUIRED must be true or false',
    ],
  ])('INTERNAL_API_KEY_REQUIRED %s', (_, variables, expected) => {
    for (const nodeEnvironment of ['development', 'test', 'production']) {
      const config = {
        ...VALID_ENVIRONMENT,
        NODE_ENV: nodeEnvironment,
        ...variables,
      };
      if (expected === null) {
        expect(() => validateEnvironment(config)).not.toThrow();
        continue;
      }
      const message = validationMessage(config);
      expect(message).toContain(expected);
      expect(message).not.toContain(FAKE_PREVIEW_KEY);
      expect(redactText(message)).toBe(message);
    }
  });

  it.each([
    ['openssl rand -hex 32', 'ab'.repeat(32)],
    ['43 characters, the shortest', 'a'.repeat(43)],
    ['128 characters, the longest', 'Z'.repeat(128)],
    ['base64url with - and _', `${'x'.repeat(41)}-_`],
  ])('accepts a key and a previous key: %s', (_, key) => {
    const environment = validateEnvironment({
      ...VALID_ENVIRONMENT,
      INTERNAL_API_KEY: key,
      INTERNAL_API_KEY_PREVIOUS: FAKE_PREVIOUS_KEY,
    });

    expect(environment.INTERNAL_API_KEY).toBe(key);
    expect(environment.INTERNAL_API_KEY_PREVIOUS).toBe(FAKE_PREVIOUS_KEY);
  });

  it.each([
    ['42 characters', 'k'.repeat(42)],
    ['129 characters', 'k'.repeat(129)],
    ['standard base64', `${'k'.repeat(42)}+/=`],
    ['a space', `${'k'.repeat(42)} k`],
    ['a non-ASCII letter', `${'k'.repeat(42)}é`],
  ])('rejects a key with %s without echoing it', (_, key) => {
    for (const variable of [
      'INTERNAL_API_KEY',
      'INTERNAL_API_KEY_PREVIOUS',
      'INTERNAL_API_KEY_PREVIEW',
    ]) {
      const message = validationMessage({
        ...VALID_ENVIRONMENT,
        INTERNAL_API_KEY: FAKE_KEY,
        [variable]: key,
      });

      expect(message).toContain(
        `${variable} must be 43 to 128 characters of A-Z, a-z, 0-9, _ or -`,
      );
      expect(message).not.toContain(key);
    }
  });

  it('refuses the previous key alone, naming the variables but not the value', () => {
    const message = validationMessage({
      ...VALID_ENVIRONMENT,
      INTERNAL_API_KEY_PREVIOUS: FAKE_PREVIOUS_KEY,
    });

    expect(message).toContain(
      'INTERNAL_API_KEY_PREVIOUS is set without INTERNAL_API_KEY; set the new key too',
    );
    expect(message).not.toContain(FAKE_PREVIOUS_KEY);
    // Logged at boot through redaction: no ":" or "=" after a name, so it stays readable.
    expect(redactText(message)).toBe(message);
  });
});

describe('validateEnvironment: AUTH_HMAC_KEY (ADR 0015)', () => {
  const FAKE_KEY = 'fake-internal-api-key-'.padEnd(64, '0');
  const WITHOUT_HMAC_KEY = {
    NODE_ENV: 'production',
    DATABASE_URL: VALID_ENVIRONMENT.DATABASE_URL,
  };

  it.each([
    ['missing', WITHOUT_HMAC_KEY],
    ['empty (KEY= in .env)', { ...WITHOUT_HMAC_KEY, AUTH_HMAC_KEY: '' }],
  ])('refuses to boot in production when it is %s', (_, config) => {
    const message = validationMessage(config);

    expect(message).toBe(
      'Invalid environment configuration:\n  - AUTH_HMAC_KEY is missing',
    );
    expect(redactText(message)).toBe(message);
  });

  it.each(['development', 'test'])(
    'leaves it unset in %s, missing or empty',
    (nodeEnvironment) => {
      for (const value of [undefined, '']) {
        const environment = validateEnvironment({
          ...WITHOUT_HMAC_KEY,
          NODE_ENV: nodeEnvironment,
          AUTH_HMAC_KEY: value,
        });
        expect(environment.AUTH_HMAC_KEY).toBeUndefined();
      }
    },
  );

  it.each(['development', 'test', 'production'])(
    'accepts a well-formed key in %s',
    (nodeEnvironment) => {
      const environment = validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: nodeEnvironment,
      });

      expect(environment.AUTH_HMAC_KEY).toBe(FAKE_AUTH_HMAC_KEY);
    },
  );

  it.each([
    ['42 characters', 'h'.repeat(42)],
    ['129 characters', 'h'.repeat(129)],
    ['standard base64', `${'h'.repeat(41)}+/=`],
    ['a non-ASCII letter', `${'h'.repeat(42)}é`],
  ])('rejects a key with %s in any NODE_ENV without echoing it', (_, key) => {
    for (const nodeEnvironment of ['development', 'production']) {
      const message = validationMessage({
        ...VALID_ENVIRONMENT,
        NODE_ENV: nodeEnvironment,
        AUTH_HMAC_KEY: key,
      });

      expect(message).toContain(
        'AUTH_HMAC_KEY must be 43 to 128 characters of A-Z, a-z, 0-9, _ or -',
      );
      expect(message).not.toContain(key);
    }
  });

  it.each([
    'INTERNAL_API_KEY',
    'INTERNAL_API_KEY_PREVIOUS',
    'INTERNAL_API_KEY_PREVIEW',
  ])(
    'refuses a key equal to %s, naming the variables but not the value',
    (variable) => {
      const message = validationMessage({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        INTERNAL_API_KEY: FAKE_KEY,
        [variable]: FAKE_AUTH_HMAC_KEY,
      });

      expect(message).toContain(
        'AUTH_HMAC_KEY is the same as an INTERNAL_API_KEY variable',
      );
      expect(message).not.toContain(FAKE_AUTH_HMAC_KEY);
      expect(redactText(message)).toBe(message);
    },
  );
});

describe('validateEnvironment: local mail (OTA-186, ADR 0020 Addendum)', () => {
  const SMTP_ENVIRONMENT = {
    ...VALID_ENVIRONMENT,
    EMAIL_PROVIDER: 'smtp',
    WEB_PUBLIC_URL: 'http://localhost:3000',
  };

  it('leaves EMAIL_PROVIDER unset and MAILPIT_SMTP_PORT at 1025 when missing or empty', () => {
    // Missing means absent, as in process.env, where a variable is never undefined.
    for (const config of [
      VALID_ENVIRONMENT,
      { ...VALID_ENVIRONMENT, EMAIL_PROVIDER: '', MAILPIT_SMTP_PORT: '' },
    ]) {
      const environment = validateEnvironment(config);
      expect(environment.EMAIL_PROVIDER).toBeUndefined();
      expect(environment.MAILPIT_SMTP_PORT).toBe(1025);
    }
  });

  it.each(['development', 'test'])(
    'accepts console and smtp in %s, and a MAILPIT_SMTP_PORT as a number',
    (nodeEnvironment) => {
      for (const provider of ['console', 'smtp']) {
        const environment = validateEnvironment({
          ...SMTP_ENVIRONMENT,
          NODE_ENV: nodeEnvironment,
          EMAIL_PROVIDER: provider,
          MAILPIT_SMTP_PORT: '2525',
        });
        expect(environment.EMAIL_PROVIDER).toBe(provider);
        expect(environment.MAILPIT_SMTP_PORT).toBe(2525);
      }
    },
  );

  it.each(['console', 'smtp', 'resend'])(
    'refuses to boot in production with EMAIL_PROVIDER %s (N5), whatever the value',
    (provider) => {
      const message = validationMessage({
        ...SMTP_ENVIRONMENT,
        NODE_ENV: 'production',
        EMAIL_PROVIDER: provider,
      });

      expect(message).toBe(
        'Invalid environment configuration:\n  - EMAIL_PROVIDER is for local mail only; unset it in production (ADR 0020 N5)',
      );
      expect(redactText(message)).toBe(message);
    },
  );

  it('boots in production with EMAIL_PROVIDER empty (KEY= in .env)', () => {
    expect(
      validateEnvironment({
        ...VALID_ENVIRONMENT,
        NODE_ENV: 'production',
        EMAIL_PROVIDER: '',
      }).EMAIL_PROVIDER,
    ).toBeUndefined();
  });

  it('rejects an unknown EMAIL_PROVIDER in development', () => {
    expect(
      validationMessage({ ...VALID_ENVIRONMENT, EMAIL_PROVIDER: 'SMTP' }),
    ).toBe(
      'Invalid environment configuration:\n  - EMAIL_PROVIDER must be one of: console, smtp',
    );
  });

  it.each([
    ['0', 'MAILPIT_SMTP_PORT must be at least 1024'],
    ['25', 'MAILPIT_SMTP_PORT must be at least 1024'],
    ['1023', 'MAILPIT_SMTP_PORT must be at least 1024'],
    ['65536', 'MAILPIT_SMTP_PORT must be at most 65535'],
    ['abc', 'MAILPIT_SMTP_PORT must be an integer'],
    ['10.5', 'MAILPIT_SMTP_PORT must be an integer'],
  ])('rejects MAILPIT_SMTP_PORT %s', (port, problem) => {
    expect(
      validationMessage({ ...VALID_ENVIRONMENT, MAILPIT_SMTP_PORT: port }),
    ).toBe(`Invalid environment configuration:\n  - ${problem}`);
  });

  it('accepts MAILPIT_SMTP_PORT 1024 and 65535', () => {
    for (const port of [1024, 65535]) {
      expect(
        validateEnvironment({
          ...VALID_ENVIRONMENT,
          MAILPIT_SMTP_PORT: String(port),
        }).MAILPIT_SMTP_PORT,
      ).toBe(port);
    }
  });

  it('gives production with smtp and no WEB_PUBLIC_URL the N5 message only', () => {
    expect(
      validationMessage({
        ...SMTP_ENVIRONMENT,
        NODE_ENV: 'production',
        WEB_PUBLIC_URL: 'not a url',
      }),
    ).toBe(
      'Invalid environment configuration:\n  - EMAIL_PROVIDER is for local mail only; unset it in production (ADR 0020 N5)',
    );
  });

  it('requires an http(s) WEB_PUBLIC_URL with smtp', () => {
    expect(
      validationMessage({ ...SMTP_ENVIRONMENT, WEB_PUBLIC_URL: undefined }),
    ).toBe('Invalid environment configuration:\n  - WEB_PUBLIC_URL is missing');
    expect(
      validationMessage({
        ...SMTP_ENVIRONMENT,
        WEB_PUBLIC_URL: 'localhost:3000',
      }),
    ).toBe(
      'Invalid environment configuration:\n  - WEB_PUBLIC_URL must be an http(s) URL',
    );
  });

  it.each(['development', 'production'])(
    'leaves WEB_PUBLIC_URL unchecked without smtp in %s',
    (nodeEnvironment) => {
      for (const provider of [undefined, 'console']) {
        const environment = validateEnvironment({
          ...VALID_ENVIRONMENT,
          NODE_ENV: nodeEnvironment,
          EMAIL_PROVIDER:
            nodeEnvironment === 'production' ? undefined : provider,
          WEB_PUBLIC_URL: 'not a url',
        });
        expect(environment.WEB_PUBLIC_URL).toBe('not a url');
      }
    },
  );
});

describe('isInsideRepo', () => {
  it('finds the monorepo root from the config module', () => {
    expect(isInsideRepo()).toBe(true);
  });
});

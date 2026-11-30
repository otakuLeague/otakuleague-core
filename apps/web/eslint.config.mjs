import { defineConfig } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import base from '../../eslint.config.mjs';

const NETWORK_RULE_MESSAGE =
  'All network calls go through src/api/client.ts (ADR 0003).';

const NETWORK_GLOBALS = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'];

/** @param {string[]} names */
const restrictedGlobals = (names) =>
  names.map((name) => ({ name, message: NETWORK_RULE_MESSAGE }));

const NETWORK_IMPORTS = [
  'http',
  'https',
  'node:http',
  'node:https',
  'undici',
].map((name) => ({ name, message: NETWORK_RULE_MESSAGE }));

// Both halves of the client (ADR 0003 OTA-184 addendum): apiClient() lives in server-client.ts, so
// every gate names both files, and a re-export from either one is caught too.
const API_CLIENT_MODULES = [
  '**/api/client',
  '**/api/client.*',
  '**/api/server-client',
  '**/api/server-client.*',
];

// createApiClient takes any base URL; pages use apiClient(), built from API_BASE_URL.
const CREATE_API_CLIENT_IMPORT = {
  group: API_CLIENT_MODULES,
  importNames: ['createApiClient'],
  message: 'Use apiClient(); only src/api builds its own client.',
};

const AUTH_API_CLIENT_IMPORT = {
  group: API_CLIENT_MODULES,
  importNames: ['apiClient', 'createApiClient'],
  message:
    'Auth code calls the API through credentialCall() or sessionCall() (src/auth/credential-call.ts, src/auth/session-call.ts).',
};

// Presence-only session cookie checks, one importer each (ADR 0015 Addendum 1f-iv-c2, decision 7).
const HAS_SESSION_COOKIE_IMPORT = {
  group: ['**/session-call', '**/session-call.*'],
  importNames: ['hasSessionCookie'],
  message:
    'hasSessionCookie() is imported only by src/auth/load-viewer.ts (ADR 0015 Addendum 1f-iv-c2, decision 7).',
};

const SESSION_COOKIE_NAMES_IMPORT = {
  group: ['**/auth-cookies', '**/auth-cookies.*'],
  importNames: ['SESSION_COOKIE_NAMES'],
  message:
    'SESSION_COOKIE_NAMES is imported only by src/auth/session-call.ts (ADR 0015 Addendum 1f-iv-c2, decision 7).',
};

const SESSION_COOKIE_GATE = [
  HAS_SESSION_COOKIE_IMPORT,
  SESSION_COOKIE_NAMES_IMPORT,
];

// esquery ends a selector regex at its first "/", so a slash inside one is written as the escape \u002F.
// next has no exports map: 'next/navigation.js' and next/dist load the same redirect().
const NEXT_NAVIGATION = '/(^|\\u002F)next\\u002Fnavigation(\\.js)?$/';
const NEXT_DIST = '/(^|\\u002F)next\\u002Fdist\\u002F/';
const REDIRECT_NAMES = '/^(redirect|permanentRedirect)$/';
const REDIRECT_MESSAGE =
  'Redirect through redirectTo() (a SafeNextPath only), redirectToSignedOut(), redirectToCheckEmail() or redirectToConfirmEmailLanding() in src/auth/redirect-to.ts (ADR 0015 Addendum 1f-iii-c).';
// Type-only imports and exports load nothing: allowed, like the auth gate's.
const VALUE = "[importKind!='type']";
const VALUE_EXPORT = "[exportKind!='type']";
const NAVIGATION_IMPORT = `ImportDeclaration${VALUE}[source.value=${NEXT_NAVIGATION}]`;

/** @param {[string, string][]} rows selector, message */
const syntaxBans = (rows) =>
  rows.map(([selector, message]) => ({ selector, message }));

// The one form the three allowlisted files use.
const NAMED_REDIRECT_IMPORT = syntaxBans([
  [
    `${NAVIGATION_IMPORT} > ImportSpecifier${VALUE}:matches([imported.name=${REDIRECT_NAMES}], [imported.value=${REDIRECT_NAMES}])`,
    REDIRECT_MESSAGE,
  ],
]);

// Banned in the allowlisted files too. A CommonJS module's default import is the whole module.
const OTHER_REDIRECT_SELECTORS = syntaxBans([
  ...[
    `${NAVIGATION_IMPORT} > :matches(ImportNamespaceSpecifier, ImportDefaultSpecifier, ImportSpecifier${VALUE}:matches([imported.name='default'], [imported.value='default']))`,
    `ExportNamedDeclaration${VALUE_EXPORT}[source.value=${NEXT_NAVIGATION}] > ExportSpecifier${VALUE_EXPORT}:matches([local.name=/^(redirect|permanentRedirect|default)$/], [local.value=/^(redirect|permanentRedirect|default)$/])`,
    `ExportAllDeclaration${VALUE_EXPORT}[source.value=${NEXT_NAVIGATION}]`,
  ].map((selector) => [selector, REDIRECT_MESSAGE]),
  [
    `:matches(ImportDeclaration${VALUE}, ExportNamedDeclaration${VALUE_EXPORT}, ExportAllDeclaration${VALUE_EXPORT})[source.value=${NEXT_DIST}]`,
    'next/dist is internal: import the public entry (ADR 0015 Addendum 1f-iii-c).',
  ],
]);

// Response redirect gate (ADR 0015 Addendum 1f-vi decision 3): a route handler answers a redirect
// with seeOther() (a landing constant, relative, no-store); the canonical-slug 308 of the proxy is
// the one exception. It catches `.redirect` on NextResponse or Response by dot, string or template
// key, directly or through one member (a namespace, globalThis), a top-level destructuring of it,
// and an aliased NextResponse import. Not seen: Reflect.get, a subclass, an aliased Response
// binding, assignment or nested destructuring, a hand-written Location header on a 3xx.
const RESPONSE_CLASS = '/^(NextResponse|Response)$/';
const REDIRECT_KEY = (/** @type {string} */ key) =>
  `:matches([${key}.name='redirect'], [${key}.value='redirect'], [${key}.quasis.0.value.cooked='redirect'])`;
const RESPONSE_REDIRECT_SELECTORS = syntaxBans(
  [
    `MemberExpression:matches([object.name=${RESPONSE_CLASS}], [object.property.name=${RESPONSE_CLASS}])${REDIRECT_KEY('property')}`,
    `VariableDeclarator:matches([init.name=${RESPONSE_CLASS}], [init.property.name=${RESPONSE_CLASS}]) > ObjectPattern > Property${REDIRECT_KEY('key')}`,
    `ImportSpecifier${VALUE}:matches([imported.name='NextResponse'], [imported.value='NextResponse'])[local.name!='NextResponse']`,
  ].map((selector) => [
    selector,
    'Answer a redirect with seeOther() (src/auth/see-other.ts); NextResponse.redirect and Response.redirect only in src/anime/slug-proxy.ts (ADR 0015 Addendum 1f-vi).',
  ]),
);

// Dynamic import gate: import() is invisible to no-restricted-imports and to the selectors above.
// Inside src/api, import('./client') and import('./server-client') stay allowed: the client's own
// folder (its tests reset modules so).
const DYNAMIC_IMPORT_SELECTORS = syntaxBans([
  [
    'ImportExpression[source.value=/(^|\\u002F)next\\u002F(navigation|dist\\u002F)/]',
    'Import next/navigation statically, so the redirect gate can see it (ADR 0015 Addendum 1f-iii-c).',
  ],
  [
    'ImportExpression[source.value=/(^|\\u002F)api\\u002F(server-)?client(\\.\\w+)?$/]',
    'Import the API client statically, so the network and auth gates can see it (ADR 0003).',
  ],
  [
    `ImportExpression[source.value=/^(${NETWORK_IMPORTS.map(({ name }) => name).join('|')})$/]`,
    NETWORK_RULE_MESSAGE,
  ],
  [
    "ImportExpression[source.type!='Literal']",
    'import() takes a string literal only, so the lint gates can see what it loads.',
  ],
]);

const REDIRECT_ALLOWLIST = [
  'src/auth/redirect-to.ts',
  'src/anime/resolve-tab.ts',
  'src/anime/season-redirect.ts',
];

// The base already ships typescript-eslint's type-checked rules, a superset of
// eslint-config-next/typescript, so only the Next.js and React rules are added here.
export default defineConfig([
  ...nextVitals,
  base,
  {
    ignores: ['src/api/client.ts'],
    rules: {
      'no-restricted-globals': ['error', ...restrictedGlobals(NETWORK_GLOBALS)],
      'no-restricted-properties': [
        'error',
        ...['globalThis', 'window', 'self', 'global'].map((object) => ({
          object,
          property: 'fetch',
          message: NETWORK_RULE_MESSAGE,
        })),
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: NETWORK_IMPORTS,
          patterns: [CREATE_API_CLIENT_IMPORT, ...SESSION_COOKIE_GATE],
        },
      ],
    },
  },
  {
    // The Sentry tunnel forwards envelopes to Sentry, not to our API: the fetch global is its
    // one exception (ADR 0003 addendum, OTA-87). The other network globals stay banned.
    files: ['src/observability/sentry-tunnel.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        ...restrictedGlobals(
          NETWORK_GLOBALS.filter((name) => name !== 'fetch'),
        ),
      ],
    },
  },
  {
    files: ['src/api/**'],
    ignores: ['src/api/client.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: NETWORK_IMPORTS, patterns: SESSION_COOKIE_GATE },
      ],
    },
  },
  {
    // Auth code calls the API only through credentialCall() (key and client IP) or sessionCall()
    // (key and Bearer), both refusing previews (ADR 0003 OTA-139 addendum, ADR 0015 Addendum
    // 1f-iv); never a third file. A later block replaces the rule's options, so the network imports
    // are repeated here.
    files: ['src/auth/**', 'app/auth/**'],
    ignores: ['src/auth/credential-call.ts', 'src/auth/session-call.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: NETWORK_IMPORTS,
          patterns: [AUTH_API_CLIENT_IMPORT, ...SESSION_COOKIE_GATE],
        },
      ],
    },
  },
  // The session cookie gate: two exceptions free one name each, restating every other option.
  {
    files: ['src/auth/session-call.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: NETWORK_IMPORTS,
          patterns: [CREATE_API_CLIENT_IMPORT, HAS_SESSION_COOKIE_IMPORT],
        },
      ],
    },
  },
  {
    files: ['src/auth/load-viewer.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: NETWORK_IMPORTS,
          patterns: [AUTH_API_CLIENT_IMPORT, SESSION_COOKIE_NAMES_IMPORT],
        },
      ],
    },
  },
  {
    // Ignored by the network blocks above (it is the network entry); it still gets this gate.
    files: ['src/api/client.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: SESSION_COOKIE_GATE }],
    },
  },
  {
    rules: {
      'no-restricted-syntax': [
        'error',
        ...NAMED_REDIRECT_IMPORT,
        ...OTHER_REDIRECT_SELECTORS,
        ...RESPONSE_REDIRECT_SELECTORS,
        ...DYNAMIC_IMPORT_SELECTORS,
      ],
    },
  },
  {
    // The only redirect() callers. The two anime files redirect to tabHref() built from the
    // API-validated canonical slug, never from request input. This block replaces the options
    // above for these files, so every other selector is repeated: only the named import is freed.
    files: REDIRECT_ALLOWLIST,
    rules: {
      'no-restricted-syntax': [
        'error',
        ...OTHER_REDIRECT_SELECTORS,
        ...RESPONSE_REDIRECT_SELECTORS,
        ...DYNAMIC_IMPORT_SELECTORS,
      ],
    },
  },
  {
    // The canonical-slug 308: the API's slug under a fixed /anime/ prefix, on the request's own
    // host. Only the response redirect is freed; every other selector is repeated.
    files: ['src/anime/slug-proxy.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...NAMED_REDIRECT_IMPORT,
        ...OTHER_REDIRECT_SELECTORS,
        ...DYNAMIC_IMPORT_SELECTORS,
      ],
    },
  },
  {
    // An eslint-disable comment cannot switch a gate off outside tests.
    ignores: ['**/*.test.ts', '**/*.test.tsx'],
    linterOptions: { noInlineConfig: true },
  },
]);

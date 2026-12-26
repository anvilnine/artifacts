// Every code a refusal can carry, and what its reader does next. docs/api.md#errors has the same list
// for people, and test/error-codes.test.js keeps the two and the code in step.
//
// `next` is one sentence for an agent that has nothing else to go by. It says when to stop and ask, so
// an agent never works around a refusal. A code that a visitor can get has none.

const DOCS = 'https://github.com/anvilnine/artifacts/blob/main/docs/';
const KEYS = 'auth.md#using-a-key';
const EDITING = 'api.md#editing-a-single-file';
const ROOM = 'deploy.md#limits';

export const ERROR_CODES = {
  invalid_request: { status: [400, 415], next: 'Correct what the error names and send the request again.' },
  wrong_type: { status: [400], next: 'Check the type of the file first. ZIP sites, PDFs, pictures and app builds go through publish_path if you have it, or the artifacts CLI. Everything else is sent as text.', docs: 'cli.md' },
  password_required: { status: [400], next: 'Ask the person which password to use, then send it as password.', docs: 'api.md#visibility' },
  link_is_public: { status: [400], next: 'The file is public and has no secret link. Set its visibility to private if the person wants to end access.', docs: 'api.md#visibility' },

  key_missing: { status: [401], next: 'Send the header "Authorization: Bearer <key>". If you have no key, stop and ask the person to make one under Connect in the dashboard.', docs: KEYS },
  key_invalid: { status: [401], next: 'Stop and tell the person that this server does not know the key. They can make a new one under Connect in the dashboard.', docs: KEYS },
  key_ended: { status: [401], next: 'Stop and tell the person that the key has expired or was turned off. They can make a new one under Connect in the dashboard.', docs: KEYS },
  admin_required: { status: [401], next: 'Stop and ask the person to do this in the dashboard. No API key you were given can do it.', docs: 'auth.md#scopes' },
  sign_in_required: { status: [401], next: 'Ask the person to do this in the dashboard, signed in.' },
  wrong_password: { status: [401] },
  link_ended: { status: [401] },
  scope_missing: { status: [403], next: 'Stop and tell the person which scope the error names. They can make a key with it under Connect in the dashboard.', docs: 'auth.md#scopes' },
  not_allowed: { status: [403], next: 'Stop and tell the person what the error says. Another route or name gives the same answer.' },
  uploads_paused: { status: [403], next: 'Stop and tell the person that this server takes no uploads now. Files that are already there stay open.', docs: ROOM },
  type_not_accepted: { status: [403], next: 'Use a format the error names, if the content fits one. Otherwise tell the person.', docs: ROOM },
  wrong_origin: { status: [403] },
  reload_needed: { status: [403] },

  artifact_not_found: { status: [404], next: 'Look for the file in the list. If it is not there, ask the person before you publish it again, because it may be in Trash.' },
  not_found: { status: [404], next: 'List what is there and use a name or ID from that list.' },
  route_not_found: { status: [404], next: 'Check the method and the path in the API guide. An older server may not have this route.', docs: 'api.md' },

  name_taken: { status: [409], next: 'Look for the name in the list. If it is the file you meant, update it. If it is not listed it may be in Trash, so ask the person before you use another name.' },
  upload_running: { status: [409], next: 'Wait a few minutes, then send the same upload again with the same X-Upload-Id. Do not send it under another name.', docs: 'api.md#sending-an-upload-again' },
  changed_elsewhere: { status: [409], next: 'Read the current state again, check that your change still fits, then send it with the new values.' },
  content_changed: { status: [409], next: 'Read the source again, keep the other changes, add yours and send it with the new revision.', docs: EDITING },
  access_changed: { status: [409], next: 'Tell the person who can open the file now, and restore only if they still want to.' },
  artifact_disabled: { status: [404, 409], next: 'Ask the person if the file may be turned on again, then enable it and repeat the request.' },
  artifact_expired: { status: [409, 410], next: 'Ask the person if the file may open again, then set a later expiry or clear it and repeat the request.' },
  artifact_in_trash: { status: [404, 409], next: 'Stop and ask the person to restore the file from Trash in the dashboard. Do not publish it again under another name.' },
  record_damaged: { status: [404, 409], next: 'Stop and give the person the error text. Whoever runs the server has to repair the record.' },
  rename_unfinished: { status: [409], next: 'Wait five minutes, then look for the file in the list and repeat the request with the name you find.' },
  source_missing: { status: [404, 409], next: 'Stop and tell the person that the stored content cannot be read. Whoever runs the server has to look at the storage.' },
  storage_blocked: { status: [409], next: 'Stop and give the person the error text. Whoever runs the server has to correct the storage folder.' },
  expiry_passed: { status: [409], next: 'Send the request again with a later expiry.' },
  pin_limit: { status: [409], next: 'Ask the person which private pin to revoke in the dashboard, then repeat the request.', docs: 'api.md#private-pins' },
  preview_blocked: { status: [409], next: 'Leave the preview as it is, or upload a picture for it. The file itself is not affected.', docs: 'api.md#automatic-previews' },
  project_not_empty: { status: [409], next: 'Leave the project, or ask the person where its files should go. Moving a file can change who may open it.' },
  setup_closed: { status: [409], next: 'Sign in with the account that exists, or follow the error text.', docs: 'auth.md#first-run-setup' },
  setup_needed: { status: [409], next: 'Create the admin account in the dashboard first.', docs: 'auth.md#first-run-setup' },
  no_room_files: { status: [409], next: 'Stop and ask the person which file to move to Trash. Never remove one yourself to make room.', docs: ROOM },
  usage_unavailable: { status: [409], next: 'Nothing was saved. Wait a minute and send the same request once. If it fails again, tell the person that the server cannot read its storage.', docs: ROOM },
  feedback_unavailable: { status: [409] },
  no_room_feedback: { status: [409] },

  too_large: { status: [413], next: 'Make the content smaller, or ask the person what to leave out.', docs: ROOM },
  no_room_storage: { status: [413], next: 'Stop and ask the person what to delete. Never remove a file yourself to make room.', docs: ROOM },
  build_not_installable: { status: [422], next: 'Tell the person why this build cannot install. The current build stays until a better one is sent.', docs: 'formats.md#refuse-a-build-that-cannot-install' },
  react_compiler_limit: { status: [422], next: 'Build the React page as a site and publish the build output as a zip.', docs: 'formats.md#jsxtsx-artifacts' },
  conversion_failed: { status: [422], next: 'Give the person the error text. They have to correct the bundle or the signing setup of the server.', docs: 'deploy.md#universal-apk-conversion' },

  too_many_requests: { status: [429], next: 'Wait as many seconds as retry_after says, then send the same request once.' },
  export_running: { status: [429], next: 'Wait as many seconds as retry_after says, then ask for the download again.' },
  // Only between the artifacts command, the page at /connect and the server. Both say what to do themselves.
  wrong_address: { status: [403] },
  https_required: { status: [403] },
  browser_refused: { status: [403] },
  not_connected: { status: [403] },
  unavailable: { status: [403] },
  code_not_found: { status: [404] },
  review_expired: { status: [409] },
  rate_limited: { status: [429] },
  authorization_pending: { status: [400] },
  slow_down: { status: [400, 429] },
  access_denied: { status: [400] },
  expired_token: { status: [400] },
  invalid_grant: { status: [400, 500] },

  server_error: { status: [500], next: 'Check if the change was saved before you repeat it. If it fails again, tell the person.' },
  preview_failed: { status: [502], next: 'Leave the preview as it is. The file itself is not affected.' },
  storage_timeout: { status: [503], next: 'Wait as many seconds as retry_after says and check if the change was saved before you repeat it.' },
  storage_refused: { status: [507], next: 'Stop and tell the person that the change was not finished. Whoever runs the server has to check the free space and the write access of its storage. Look at the file before anybody repeats the change.' },
};

// For a refusal whose text says enough. 401 and 409 are not here: their reader has to know which one it is.
const BY_STATUS = {
  400: 'invalid_request', 403: 'not_allowed', 404: 'not_found', 410: 'artifact_expired', 413: 'too_large',
  415: 'invalid_request', 422: 'conversion_failed', 429: 'too_many_requests', 500: 'server_error',
};

// The body of every refusal: REST sends it as it is, MCP puts it in structuredContent.
export function errorBody({ status, message, code = BY_STATUS[status], retryAfter, currentRevision }) {
  const { next, docs } = ERROR_CODES[code] ?? {};
  return {
    error: message,
    ...(code && { code }),
    ...(next && { next_step: next }),
    ...(docs && { docs_url: DOCS + docs }),
    ...(retryAfter && { retry_after: retryAfter }),
    ...(currentRevision && { currentRevision }),
  };
}

// Answers a refusal. A Retry-After header that is already set is repeated in the body.
export function refuse(res, answer) {
  if (answer.retryAfter) res.set('Retry-After', String(answer.retryAfter));
  const retryAfter = Number(res.get('Retry-After')) || undefined;
  return res.status(answer.status).json(errorBody({ ...answer, retryAfter }));
}

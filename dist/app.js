'use strict';
const $ = (id) => document.getElementById(id);
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CONFIG = 'vocat-drive-config-v1';
const deployed = globalThis.VOCAT_DRIVE_CONFIG || {};
const managed =
  typeof deployed.clientId === 'string' &&
  deployed.clientId.endsWith('.apps.googleusercontent.com') &&
  typeof deployed.apiKey === 'string' &&
  !!deployed.apiKey &&
  /^\d+$/.test(deployed.appId);
let model = null,
  editing = null,
  dirty = false,
  busy = false,
  dbName = 'vocat.db',
  source = null,
  folder = null,
  token = null,
  expires = 0,
  email = '',
  lastDeleted = null;
const sqlReady = initSqlJs({ locateFile: (f) => 'vendor/' + f });
sqlReady.catch(() =>
  tell('SQLite 엔진을 불러오지 못했습니다. vendor 폴더를 함께 배포했는지 확인하세요.')
);
function tell(s) {
  $('status').textContent = s;
}
function config() {
  return {
    clientId: $('client-id').value.trim(),
    apiKey: $('api-key').value.trim(),
    appId: $('app-id').value.trim(),
    account: $('account').value.trim().toLowerCase(),
  };
}
try {
  const c = JSON.parse(localStorage.getItem(CONFIG) || '{}');
  for (const [id, key] of [
    ['client-id', 'clientId'],
    ['api-key', 'apiKey'],
    ['app-id', 'appId'],
    ['account', 'account'],
  ])
    $(id).value = c[key] || '';
} catch {}
if (managed) {
  for (const [id, key] of [
    ['client-id', 'clientId'],
    ['api-key', 'apiKey'],
    ['app-id', 'appId'],
  ]) {
    const input = $(id);
    input.value = deployed[key];
    input.readOnly = true;
  }
  $('settings-note').textContent =
    '배포 설정이 적용되었습니다. Google 로그인만 하세요. 특정 계정만 사용하려면 이메일을 저장하세요.';
}
function signedIn() {
  return !!token && Date.now() < expires;
}
function controls() {
  for (const b of document.querySelectorAll('button')) b.disabled = busy;
  $('submit').disabled = busy || !model;
  $('book').disabled = busy || !model;
  $('familiar').disabled = busy || !model;
  for (const input of document.querySelectorAll('.familiar-control'))
    input.disabled = busy || !model;
  $('export').disabled = busy || !model;
  $('legacy').disabled = busy || !model;
  $('exam-open').disabled = busy || !model;
  $('slide-open').disabled = busy || !model;
  $('merge-open').disabled = busy || !model;
  $('merge-undo').disabled = busy || !mergeReceipt;
  $('merge-apply').disabled = busy || !mergePreview?.groups.length;
  $('reference-open').disabled = busy || !model || !signedIn();
  referenceControls();
  slideControls();
  $('folder').disabled = busy || !signedIn();
  $('drive-open').disabled = busy || !signedIn() || !folder;
  $('upload').disabled = busy || !signedIn() || !source || source.email !== email || !dirty;
  $('logout').disabled = busy || !token;
  $('undo-delete').disabled = busy || !lastDeleted;
  $('badge').textContent = model ? (dirty ? '미저장 변경 있음' : 'DB 불러옴') : 'DB를 불러오세요';
}
async function run(fn) {
  if (busy) return;
  busy = true;
  controls();
  try {
    await fn();
  } catch (e) {
    tell(e.message || '작업에 실패했습니다.');
  } finally {
    busy = false;
    controls();
  }
}
function reset() {
  editing = null;
  $('form').reset();
  $('form-title').textContent = '새 단어 기록';
  $('submit').textContent = '＋ 단어 추가';
  $('cancel').hidden = true;
}
function cell(cls, text) {
  const x = document.createElement('div');
  x.className = cls;
  x.textContent = text;
  return x;
}
const FAMILIAR_OPTIONS = [
  { value: -1, label: '미암기' },
  { value: 0, label: '미분류' },
  { value: 1, label: '암기 완료' },
];
function statePicker(item) {
  const select = document.createElement('select');
  select.className = 'familiar-control';
  select.dataset.wordId = item.id;
  select.setAttribute('aria-label', (item.word || '단어') + ' 학습 상태');
  for (const state of FAMILIAR_OPTIONS) {
    const option = document.createElement('option');
    option.value = String(state.value);
    option.textContent = state.label;
    select.append(option);
  }
  const current = String(item.familiar ?? 0);
  if (!FAMILIAR_OPTIONS.some((state) => String(state.value) === current)) {
    const option = document.createElement('option');
    option.value = current;
    option.textContent = '기존 상태 (' + current + ')';
    option.disabled = true;
    select.append(option);
  }
  select.value = current;
  select.onchange = () =>
    run(async () => {
      try {
        const familiar = Number(select.value);
        model.setFamiliar(item.id, $('book').value, familiar);
        if (editing === item.id) $('familiar').value = String(familiar);
        dirty = true;
        const state = FAMILIAR_OPTIONS.find((state) => state.value === familiar);
        tell(
          '학습 상태를 ' +
            state.label +
            '(으)로 변경했습니다. 다운로드 또는 Drive 업로드로 저장하세요.'
        );
      } catch (error) {
        select.value = String(item.familiar ?? 0);
        throw error;
      }
      render();
    }).then(() => {
      // Rendering replaces the control. Restore focus after controls are enabled.
      const control = Array.from($('rows').querySelectorAll('.familiar-control')).find(
        (input) => input.dataset.wordId === item.id
      );
      control?.focus();
    });
  return select;
}
function render() {
  const all = model ? model.words($('book').value) : [];
  const query = $('search').value.trim().toLocaleLowerCase();
  const list = all.filter((item) =>
    (String(item.word || '') + ' ' + String(item.meaning || '')).toLocaleLowerCase().includes(query)
  );
  $('count').textContent = all.length;
  $('summary').textContent = query
    ? `${list.length}개 검색됨 / 전체 ${all.length}개`
    : `총 ${all.length}개 단어`;
  $('rows').replaceChildren();
  if (!list.length) {
    const empty = cell('empty', '');
    empty.append(cell('empty-symbol', 'Aa'));
    const title = document.createElement('strong');
    title.textContent = !model
      ? 'voCat DB를 불러오세요'
      : query
        ? '일치하는 단어가 없어요'
        : '첫 단어를 기록해 보세요';
    empty.append(title);
    $('rows').append(empty);
  }
  for (const item of list) {
    const row = cell('row', '');
    const word = cell('word', item.word || '');
    word.append(statePicker(item));
    row.append(word, cell('meaning', item.meaning || ''));
    const actions = cell('row-actions', '');
    const edit = document.createElement('button');
    edit.className = 'icon';
    edit.textContent = '수정';
    edit.disabled = busy;
    edit.setAttribute('aria-label', (item.word || '단어') + ' 수정');
    edit.onclick = () => {
      if (busy) return;
      editing = item.id;
      $('word').value = item.word || '';
      $('meaning').value = item.meaning || '';
      const state = String(item.familiar ?? 0);
      // A legacy unknown value remains stored unless a known state is selected.
      $('familiar').value = FAMILIAR_OPTIONS.some((option) => String(option.value) === state)
        ? state
        : '';
      $('form-title').textContent = '단어 수정';
      $('submit').textContent = '변경 저장';
      $('cancel').hidden = false;
      $('word').focus();
    };
    const remove = document.createElement('button');
    remove.className = 'icon danger';
    remove.textContent = '삭제';
    remove.disabled = busy;
    remove.setAttribute('aria-label', (item.word || '단어') + ' 삭제');
    remove.onclick = () =>
      run(async () => {
        if (
          !confirm(
            '“' + (item.word || '단어') + '”을 삭제할까요? Drive 반영은 업로드 후 이루어집니다.'
          )
        )
          return;
        const book = $('book').value;
        model.setDeleted(item.id, book, true);
        lastDeleted = { id: item.id, book };
        $('undo-delete').hidden = false;
        if (editing === item.id) reset();
        dirty = true;
        render();
        tell(
          '단어를 삭제했습니다. 실수했다면 삭제 취소를 누르세요. Drive 반영은 업로드가 필요합니다.'
        );
      });
    actions.append(edit, remove);
    row.append(actions);
    $('rows').append(row);
  }
  controls();
}
function replaceAllowed() {
  return (
    !dirty || confirm('현재 편집 내용이 사라집니다. 먼저 .db를 다운로드했나요? 새 DB로 바꿀까요?')
  );
}
async function loadDB(bytes, name, driveSource) {
  if (bytes.length > 30 * 1024 * 1024) throw Error('이 버전은 30MB 이하 DB를 지원합니다.');
  if (new TextDecoder().decode(bytes.slice(0, 16)) !== 'SQLite format 3\0')
    throw Error('SQLite DB 파일이 아닙니다.');
  const SQL = await sqlReady;
  const next = new VocatDB(SQL, bytes);
  const books = next.books();
  if (!books.length) {
    next.close();
    throw Error('사용 가능한 단어장이 없습니다. voCat에서 단어장을 먼저 만들어 주세요.');
  }
  if (model) model.close();
  model = next;
  mergeReceipt = null;
  mergePreview = null;
  $('merge-undo').hidden = true;
  lastDeleted = null;
  $('undo-delete').hidden = true;
  dbName = name;
  source = driveSource;
  dirty = false;
  reset();
  $('book').replaceChildren();
  for (const b of books) {
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = b.name || '이름 없는 단어장';
    $('book').append(o);
  }
  $('db-info').textContent = (source ? 'Drive: ' : '로컬: ') + name;
  render();
  tell('DB를 불러왔습니다. 단어장을 선택하고 편집하세요.');
}
$('save-settings').onclick = () =>
  run(async () => {
    const c = config();
    if (token) throw Error('연결을 해제한 다음 설정을 변경하세요.');
    if (
      !c.clientId.endsWith('.apps.googleusercontent.com') ||
      !c.apiKey ||
      !/^\d+$/.test(c.appId) ||
      !$('account').checkValidity() ||
      (!managed && !c.account)
    )
      throw Error('Client ID, API Key, 프로젝트 번호, 이메일을 모두 입력하세요.');
    localStorage.setItem(CONFIG, JSON.stringify(managed ? { account: c.account } : c));
    tell('설정을 저장했습니다. Google 로그인 버튼을 누르세요.');
  });
$('local-open').onclick = () => {
  if (replaceAllowed()) $('file').click();
};
$('file').onchange = (e) => {
  const f = e.target.files[0];
  if (f)
    run(async () => {
      if (f.size > 30 * 1024 * 1024) throw Error('30MB 이하 DB를 선택하세요.');
      await loadDB(new Uint8Array(await f.arrayBuffer()), f.name, null);
    });
  e.target.value = '';
};
$('book').onchange = () => {
  reset();
  render();
};
$('search').oninput = render;
$('cancel').onclick = () => {
  reset();
  tell('수정을 취소했습니다.');
};
$('form').onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    if (!model) throw Error('먼저 DB를 불러오세요.');
    const was = editing;
    model.save({
      id: editing,
      book: $('book').value,
      word: $('word').value,
      meaning: $('meaning').value,
      familiar: $('familiar').value === '' ? undefined : Number($('familiar').value),
    });
    dirty = true;
    reset();
    render();
    $('word').focus();
    tell(
      was
        ? '변경했습니다. 다운로드 또는 Drive 업로드로 저장하세요.'
        : '단어를 추가했습니다. 다운로드 또는 Drive 업로드로 저장하세요.'
    );
  });
};
$('undo-delete').onclick = () =>
  run(async () => {
    if (!lastDeleted) return;
    model.setDeleted(lastDeleted.id, lastDeleted.book, false);
    lastDeleted = null;
    $('undo-delete').hidden = true;
    dirty = true;
    render();
    tell('마지막으로 삭제한 단어를 복구했습니다.');
  });
function download(bytes, name) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.sqlite3' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
$('export').onclick = () =>
  run(async () => {
    download(model.export(), dbName.replace(/\.db$/i, '') + '-edited.db');
    tell('수정한 DB 다운로드를 요청했습니다. Drive에는 아직 업로드하지 않았습니다.');
  });
$('legacy').onclick = () =>
  run(async () => {
    const items = JSON.parse(localStorage.getItem('vocat-word-note-v1') || '[]');
    if (!Array.isArray(items) || !items.length)
      throw Error(
        '이 주소의 브라우저에 이전 노트가 없습니다. 이전 HTML에서 JSON으로 내보낸 자료는 별도 변환이 필요합니다.'
      );
    if (
      items.length > 10000 ||
      items.some(
        (x) =>
          !x ||
          typeof x.word !== 'string' ||
          typeof x.meaning !== 'string' ||
          !x.word.trim() ||
          !x.meaning.trim() ||
          x.word.length > 200 ||
          x.meaning.length > 2000
      )
    )
      throw Error('이전 노트 데이터가 올바르지 않습니다.');
    if (!confirm(items.length + '개를 현재 단어장에 추가할까요? 기존 항목과 중복될 수 있습니다.'))
      return;
    const snapshot = model.export();
    try {
      for (const item of items)
        model.save({ book: $('book').value, word: item.word, meaning: item.meaning });
    } catch (e) {
      const SQL = await sqlReady;
      model.close();
      model = new VocatDB(SQL, snapshot);
      throw e;
    }
    dirty = true;
    reset();
    render();
    tell('이전 노트를 추가했습니다. .db로 저장하세요.');
  });
function clearAuth() {
  token = null;
  expires = 0;
  email = '';
  folder = null;
  $('account-info').textContent = 'Google 계정이 연결되지 않았습니다.';
  controls();
}
$('login').onclick = () => {
  if (busy) return;
  try {
    if (location.protocol === 'file:')
      throw Error('Google 로그인은 Render 또는 localhost 주소에서 사용하세요.');
    const c = config();
    if (!c.clientId || (!managed && !c.account) || !c.apiKey || !c.appId) {
      $('settings').open = true;
      throw Error('Google Drive 연결 설정을 먼저 입력하세요.');
    }
    if (!window.google?.accounts?.oauth2)
      throw Error('Google 로그인 모듈이 로딩 중이거나 차단됐습니다. 잠시 후 다시 누르세요.');
    const client = google.accounts.oauth2.initTokenClient({
      client_id: c.clientId,
      scope: SCOPE + ' openid email',
      ...(c.account ? { hint: c.account } : {}),
      include_granted_scopes: false,
      error_callback: () => {
        tell('로그인 창이 닫혔거나 차단됐습니다. 다시 시도하세요.');
      },
      callback: (r) =>
        run(async () => {
          if (r.error) throw Error('Google 권한 승인 실패: ' + r.error);
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) {
            clearAuth();
            throw Error('선택한 Drive 파일 접근 권한을 승인해야 합니다.');
          }
          clearAuth();
          const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            signal: AbortSignal.timeout(30000),
            headers: { Authorization: 'Bearer ' + r.access_token },
          });
          if (!response.ok) throw Error('로그인 계정을 확인할 수 없습니다.');
          const user = await response.json();
          if (
            !user.email ||
            !user.email_verified ||
            (c.account && user.email.toLowerCase() !== c.account)
          )
            throw Error('설정한 Google 계정으로 로그인하세요.');
          token = r.access_token;
          expires = Date.now() + Number(r.expires_in) * 1000 - 30000;
          email = user.email.toLowerCase();
          $('account-info').textContent = '연결됨: ' + email;
          tell('Google 계정을 확인했습니다. vocat 폴더를 선택하세요.');
        }),
    });
    client.requestAccessToken({ prompt: 'select_account' });
  } catch (e) {
    tell(e.message);
  }
};
$('logout').onclick = () => {
  if (token) google.accounts.oauth2.revoke(token, () => {});
  clearAuth();
  tell('Google 연결을 해제했습니다. 편집 중인 DB는 유지됩니다.');
};
async function api(path, options = {}) {
  if (!signedIn()) throw Error('Google 로그인이 만료됐습니다. 다시 로그인하세요.');
  const response = await fetch('https://www.googleapis.com/' + path, {
    signal: AbortSignal.timeout(30000),
    ...options,
    headers: { Authorization: 'Bearer ' + token, ...options.headers },
  });
  if (!response.ok) {
    if (response.status === 401) clearAuth();
    let message = '';
    try {
      message = (await response.json()).error?.message || '';
    } catch {}
    throw Error('Drive 요청 실패 (' + response.status + '): ' + message);
  }
  return response;
}
async function meta(id) {
  return (
    await api(
      'drive/v3/files/' +
        encodeURIComponent(id) +
        '?fields=id,name,mimeType,parents,version,md5Checksum,size,trashed,capabilities(canEdit)'
    )
  ).json();
}
async function picker(mode) {
  if (!window.gapi) throw Error('Google 파일 선택 모듈을 불러오지 못했습니다.');
  await new Promise((resolve, reject) =>
    gapi.load('picker', {
      callback: resolve,
      onerror: () => reject(Error('Google Picker 로딩 실패')),
      timeout: 15000,
      ontimeout: () => reject(Error('Google Picker 로딩 시간 초과')),
    })
  );
  const c = config();
  return new Promise((resolve, reject) => {
    let view;
    if (mode === 'folder') {
      view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(true);
    } else {
      view = new google.picker.DocsView(google.picker.ViewId.DOCS)
        .setIncludeFolders(true)
        .setSelectFolderEnabled(false);
      if (mode === 'file') view.setParent(folder.id);
    }
    new google.picker.PickerBuilder()
      .addView(view)
      .setAppId(c.appId)
      .setDeveloperKey(c.apiKey)
      .setOAuthToken(token)
      .setOrigin(location.origin)
      .setTitle(
        mode === 'folder'
          ? 'vocat 폴더를 선택하세요'
          : mode === 'reference'
            ? '참고용 단어장 DB를 선택하세요'
            : 'vocat 폴더의 .db 파일을 선택하세요'
      )
      .setCallback((data) => {
        if (data.action === google.picker.Action.PICKED) resolve(data.docs[0]);
        else if (data.action === google.picker.Action.CANCEL) resolve(null);
        else if (data.action === 'error') reject(Error('파일 선택에 실패했습니다.'));
      })
      .build()
      .setVisible(true);
  });
}
$('folder').onclick = () =>
  run(async () => {
    const chosen = await picker('folder');
    if (!chosen) return;
    const f = await meta(chosen.id);
    if (
      f.mimeType !== 'application/vnd.google-apps.folder' ||
      f.name.toLowerCase() !== 'vocat' ||
      f.trashed
    )
      throw Error('이름이 vocat인 폴더를 선택하세요.');
    folder = f;
    tell('vocat 폴더를 선택했습니다. Drive DB 불러오기를 누르세요.');
  });
$('drive-open').onclick = () =>
  run(async () => {
    if (!replaceAllowed()) return;
    const chosen = await picker('file');
    if (!chosen) return;
    const before = await meta(chosen.id);
    if (
      before.trashed ||
      !before.name.toLowerCase().endsWith('.db') ||
      !before.parents?.includes(folder.id)
    )
      throw Error('선택한 vocat 폴더 안의 .db 파일을 선택하세요.');
    if (Number(before.size) > 30 * 1024 * 1024) throw Error('30MB 이하 DB를 선택하세요.');
    const bytes = new Uint8Array(
      await (
        await api('drive/v3/files/' + encodeURIComponent(before.id) + '?alt=media')
      ).arrayBuffer()
    );
    const after = await meta(before.id);
    if (before.version !== after.version)
      throw Error('다운로드 중 Drive 파일이 변경됐습니다. 다시 불러오세요.');
    await loadDB(bytes, after.name, { ...after, folderId: folder.id, email });
  });
async function sha(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (x) =>
    x.toString(16).padStart(2, '0')
  ).join('');
}
$('upload').onclick = () =>
  run(async () => {
    if (!source || source.email !== email) throw Error('DB를 불러온 계정으로 로그인하세요.');
    if (
      !confirm(
        '현재 Drive DB를 백업한 다음 편집한 DB로 교체합니다. 모바일에서 업로드 중인 작업이 없는지 확인하세요. 계속할까요?'
      )
    )
      return;
    const bytes = model.export();
    const current = await meta(source.id);
    if (current.version !== source.version || current.md5Checksum !== source.md5Checksum)
      throw Error(
        'Drive 원본이 변경됐습니다. .db를 다운로드하여 편집본을 보관한 뒤 최신 DB를 다시 불러오세요.'
      );
    if (!current.capabilities?.canEdit) throw Error('이 파일에 쓰기 권한이 없습니다.');
    const backup = await (
      await api(
        'drive/v3/files/' + encodeURIComponent(source.id) + '/copy?fields=id,name,md5Checksum',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: dbName + '.backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '.bak',
            parents: [source.folderId],
          }),
        }
      )
    ).json();
    if (backup.md5Checksum !== source.md5Checksum)
      throw Error('백업 내용이 원본과 다릅니다. 원본 파일은 교체하지 않았습니다.');
    const check = await meta(source.id);
    if (check.version !== source.version)
      throw Error('백업 중 원본이 변경됐습니다. 업로드를 중단했습니다. 최신 DB를 다시 불러오세요.');
    const fileId = source.id;
    try {
      await api('upload/drive/v3/files/' + encodeURIComponent(fileId) + '?uploadType=media', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/vnd.sqlite3' },
        body: new Blob([bytes]),
      });
      const uploaded = new Uint8Array(
        await (
          await api('drive/v3/files/' + encodeURIComponent(fileId) + '?alt=media')
        ).arrayBuffer()
      );
      if ((await sha(bytes)) !== (await sha(uploaded)))
        throw Error(
          '업로드 후 내용이 일치하지 않습니다. 자동 백업과 로컬 다운로드 파일을 확인하세요.'
        );
      const fresh = await meta(fileId);
      source = { ...fresh, folderId: source.folderId, email };
      dirty = false;
      tell(
        'Drive 업로드와 내용 검증이 완료됐습니다. 백업: ' +
          backup.name +
          ' / 이제 voCat에서 다운로드하세요.'
      );
    } catch (e) {
      source = null;
      throw Error(e.message + ' 재시도 전에 Drive DB를 다시 불러오세요. 원본 백업: ' + backup.name);
    }
  });
window.addEventListener('beforeunload', (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});
/* Exam UI. It uses a snapshot of the selected book and never mutates model or dirty. */
let examRows = [],
  examSession = null;
function examScreen(screen) {
  for (const id of ['setup', 'question', 'result']) $('exam-' + id).hidden = id !== screen;
}
function examSetup() {
  examSession = null;
  examRows = model.quizWords($('book').value);
  const available = VocatExam.counts(examRows),
    select = $('exam-mode');
  select.replaceChildren();
  for (const mode of VocatExam.MODES) {
    const option = document.createElement('option');
    option.value = mode.value;
    option.textContent = mode.label + ' (' + available[mode.value] + '개)';
    option.disabled = available[mode.value] === 0;
    select.append(option);
  }
  select.value = 'all';
  $('exam-source').textContent = $('book').selectedOptions[0]?.textContent || '현재 단어장';
  $('exam-start').disabled = available.all === 0;
  examScreen('setup');
}
function examBegin(rows, mode) {
  examSession = new VocatExam.Session(rows, mode, Math.random, examRows);
  if (!examSession.questions.length) {
    examSetup();
    return;
  }
  examScreen('question');
  examQuestion();
}
function examQuestion() {
  const q = examSession.current;
  if (!q) {
    examResult();
    return;
  }
  $('exam-position').textContent = examSession.index + 1 + ' / ' + examSession.questions.length;
  $('exam-correct').textContent = '정답 ' + examSession.correctCount + '개';
  $('exam-progress').max = examSession.questions.length;
  $('exam-progress').value = examSession.index;
  $('exam-meaning').textContent = q.meaning;
  $('exam-hint').hidden = !q.hint;
  $('exam-hint').textContent = q.hint ? '영어 중복 단어 힌트: ' + q.hint + '…' : '';
  const input = $('exam-answer');
  input.value = '';
  input.disabled = false;
  $('exam-check').hidden = false;
  $('exam-check').disabled = false;
  $('exam-skip').hidden = false;
  $('exam-skip').disabled = false;
  $('exam-next').hidden = true;
  $('exam-feedback').hidden = true;
  input.focus();
}
function examAnswer(skip = false) {
  if (!examSession || examSession.done) return;
  const input = $('exam-answer'),
    result = examSession.answer(input.value, skip);
  if (!result) {
    if (!examSession.answered) input.focus();
    return;
  }
  input.disabled = true;
  $('exam-check').hidden = true;
  $('exam-skip').hidden = true;
  const feedback = $('exam-feedback');
  feedback.dataset.correct = String(result.correct);
  feedback.textContent = result.correct
    ? '정답입니다.'
    : (result.skipped ? '건너뛰었습니다.' : '오답입니다.') + '\n정답: ' + result.question.word;
  feedback.hidden = false;
  $('exam-correct').textContent = '정답 ' + examSession.correctCount + '개';
  $('exam-progress').value = examSession.index + 1;
  $('exam-next').textContent =
    examSession.index + 1 === examSession.questions.length ? '결과 보기' : '다음';
  $('exam-next').hidden = false;
  $('exam-next').disabled = false;
  $('exam-next').focus();
}
function examResult() {
  examScreen('result');
  const total = examSession.questions.length,
    correct = examSession.correctCount,
    wrong = examSession.wrong;
  $('exam-result-caption').textContent = total + '문제 중 ' + correct + '개 정답';
  $('exam-score').textContent = Math.round((correct / total) * 100) + '%';
  const list = $('exam-review');
  list.replaceChildren();
  for (const r of wrong) {
    const row = cell('exam-review-item', ''),
      left = cell('', ''),
      right = cell('', '');
    const word = document.createElement('strong');
    word.textContent = r.question.word;
    left.append(word, cell('muted', r.question.meaning));
    right.append(cell('muted', '입력한 답'), cell('', r.skipped ? '(건너뜀)' : r.input));
    row.append(left, right);
    list.append(row);
  }
  $('exam-review-wrap').hidden = wrong.length === 0;
  $('exam-retry').hidden = wrong.length === 0;
  $(wrong.length ? 'exam-retry' : 'exam-restart').focus();
}
$('exam-open').onclick = () => {
  if (!model || busy) return;
  try {
    examSetup();
    $('exam-dialog').showModal();
    $('exam-mode').focus();
  } catch (e) {
    tell(e.message || '시험을 시작할 수 없습니다.');
  }
};
$('exam-mode').onchange = () => {
  $('exam-start').disabled = !VocatExam.select(examRows, $('exam-mode').value).length;
};
$('exam-start').onclick = () => examBegin(examRows, $('exam-mode').value);
$('exam-form').onsubmit = (e) => {
  e.preventDefault();
  examAnswer();
};
$('exam-skip').onclick = () => examAnswer(true);
$('exam-next').onclick = () => {
  if (examSession?.next()) examQuestion();
};
$('exam-restart').onclick = () => {
  examSetup();
  $('exam-mode').focus();
};
$('exam-retry').onclick = () => {
  if (examSession?.wrong.length)
    examBegin(
      examSession.wrong.map((r) => r.question),
      'all'
    );
};
$('exam-close').onclick = () => $('exam-dialog').close();
$('exam-dialog').addEventListener('close', () => {
  examRows = [];
  examSession = null;
  $('exam-open').focus();
});

/* Keyboard-driven word slides use the same database writes as the list editor. */
let slideSession = null;
let slideMask = 'word';
function slideControls() {
  const active = Boolean(slideSession && slideSession.index < slideSession.words.length);
  for (const id of ['slide-unclassified', 'slide-unfamiliar', 'slide-familiar']) {
    $(id).disabled = busy || !active;
  }
  $('slide-prev').disabled = busy || !slideSession || slideSession.index === 0;
  $('slide-next').disabled = busy || !active;
  $('slide-mask').disabled = busy || !active;
}
function slideApplyMask() {
  const hideWord = slideMask === 'word';
  $('slide-word').hidden = hideWord;
  $('slide-word-mask').hidden = !hideWord;
  $('slide-meaning').hidden = !hideWord;
  $('slide-meaning-mask').hidden = hideWord;
  const label = hideWord ? '영어 가림' : '한글 뜻 가림';
  $('slide-mask').textContent = 'O · ' + label;
  $('slide-mask').setAttribute('aria-label', label + '. 가림 언어 전환');
}
function slideToggleMask() {
  if (busy || !slideSession || slideSession.index >= slideSession.words.length) return false;
  slideMask = slideMask === 'word' ? 'meaning' : 'word';
  slideApplyMask();
  return true;
}
function slideRender() {
  if (!slideSession) return;
  const { words, index } = slideSession;
  const word = words[index];
  $('slide-position').textContent = Math.min(index + 1, words.length) + ' / ' + words.length;
  $('slide-progress').max = words.length;
  $('slide-progress').value = index;
  $('slide-card').hidden = !word;
  $('slide-finish').hidden = Boolean(word);
  $('slide-state').textContent = '';
  if (word) {
    $('slide-word').textContent = word.word || '단어 없음';
    $('slide-meaning').textContent = word.meaning || '뜻 없음';
    slideApplyMask();
    const state = FAMILIAR_OPTIONS.find((state) => state.value === word.familiar);
    $('slide-state').textContent =
      '현재 상태 · ' + (state ? state.label : '기존 상태 (' + word.familiar + ')');
    for (const [id, value] of [
      ['slide-unclassified', 0],
      ['slide-unfamiliar', -1],
      ['slide-familiar', 1],
    ]) {
      $(id).setAttribute('aria-pressed', String(word.familiar === value));
    }
  }
  slideControls();
}
function slideFocus() {
  if (!slideSession) return;
  const finished = slideSession.index === slideSession.words.length;
  $(finished ? 'slide-finish' : 'slide-card').focus();
}
function slideMove(step) {
  if (busy || !slideSession) return false;
  const next = slideSession.index + step;
  if (next < 0 || next > slideSession.words.length) return false;
  slideSession.index = next;
  $('slide-feedback').textContent = '';
  slideRender();
  slideFocus();
  return true;
}
function slideClassify(familiar) {
  return run(async () => {
    if (!slideSession) return;
    const word = slideSession.words[slideSession.index];
    if (!word) return;
    try {
      model.setFamiliar(word.id, slideSession.book, familiar);
    } catch (error) {
      $('slide-feedback').textContent = '저장 실패 · ' + error.message;
      throw error;
    }
    word.familiar = familiar;
    if (editing === word.id) $('familiar').value = String(familiar);
    dirty = true;
    const state = FAMILIAR_OPTIONS.find((state) => state.value === familiar);
    $('slide-feedback').textContent = (word.word || '단어') + ' → ' + state.label;
    slideSession.index++;
    slideRender();
  }).then(slideFocus);
}
$('slide-open').onclick = () => {
  if (!model || busy) return;
  const book = $('book').value;
  const words = model.words(book).map((word) => ({ ...word }));
  if (!words.length) {
    tell('현재 단어장에 슬라이드로 볼 단어가 없습니다.');
    return;
  }
  slideSession = { book, words, index: 0, returnFocus: document.activeElement };
  $('slide-source').textContent = $('book').selectedOptions[0]?.textContent || '현재 단어장';
  $('slide-feedback').textContent = '';
  slideRender();
  $('slide-dialog').showModal();
  slideFocus();
};
$('slide-mask').onclick = slideToggleMask;
$('slide-prev').onclick = () => slideMove(-1);
$('slide-next').onclick = () => slideMove(1);
$('slide-unclassified').onclick = () => slideClassify(0);
$('slide-unfamiliar').onclick = () => slideClassify(-1);
$('slide-familiar').onclick = () => slideClassify(1);
$('slide-close').onclick = () => $('slide-dialog').close();
$('slide-dialog').addEventListener('close', () => {
  const returnFocus = slideSession?.returnFocus;
  slideSession = null;
  render();
  if (returnFocus?.isConnected && !returnFocus.disabled) returnFocus.focus();
  else $('slide-open').focus();
});

/* A second DB supplies reference words. Only explicit imports write to the main DB. */
// Duplicate changes stay in the personal DB; reference DBs are read-only.
let mergePreview = null;
let mergeReceipt = null;
let mergeReturn = null;
$('merge-open').onclick = () =>
  run(async () => {
    if (!model) return;
    const book = $('book').value;
    const groups = model.duplicateGroups(book);
    mergePreview = { book, groups };
    mergeReturn = document.activeElement;
    const removed = groups.reduce((count, group) => count + group.entries.length - 1, 0);
    const name = $('book').selectedOptions[0]?.textContent || '현재 단어장';
    $('merge-summary').textContent =
      name + ' · ' + groups.length + '개 중복 묶음 · ' + removed + '개 정리';
    $('merge-feedback').textContent = groups.length ? '' : '병합할 중복 단어가 없습니다.';
    $('merge-preview').replaceChildren();
    for (const group of groups) {
      const item = document.createElement('div');
      item.className = 'word-row';
      const entry = group.entries[0];
      item.append(
        cell('word', entry.word),
        cell('meaning', entry.meaning),
        cell(
          'muted',
          group.entries.length +
            '개 → 1개 · ' +
            FAMILIAR_OPTIONS.find((option) => option.value === group.familiar).label
        )
      );
      $('merge-preview').append(item);
    }
    $('merge-dialog').showModal();
    $('merge-close').focus();
  });
$('merge-close').onclick = () => $('merge-dialog').close();
$('merge-dialog').addEventListener('close', () => {
  mergePreview = null;
  controls();
  if (mergeReturn?.isConnected) mergeReturn.focus();
});
$('merge-apply').onclick = () =>
  run(async () => {
    if (!model || !mergePreview?.groups.length) return;
    try {
      const receipt = model.mergeDuplicates(mergePreview.book, mergePreview.groups);
      mergeReceipt = receipt;
      $('merge-undo').hidden = false;
      // A previous single-delete undo must not resurrect an item consumed by a merge.
      lastDeleted = null;
      $('undo-delete').hidden = true;
      editing = null;
      reset();
      dirty = true;
      $('merge-dialog').close();
      render();
      tell(
        '중복 ' +
          receipt.removed +
          '개를 병합했습니다. 병합 취소로 되돌릴 수 있습니다. Drive 업로드 또는 DB 다운로드로 저장하세요.'
      );
    } catch (error) {
      $('merge-feedback').textContent = error.message;
      throw error;
    }
  });
$('merge-undo').onclick = () =>
  run(async () => {
    if (!model || !mergeReceipt) return;
    model.undoDuplicateMerge(mergeReceipt);
    mergeReceipt = null;
    $('merge-undo').hidden = true;
    dirty = true;
    reset();
    render();
    tell('마지막 병합을 취소했습니다. Drive 업로드 또는 DB 다운로드로 저장하세요.');
  });

let referenceModel = null;
let referenceSession = null;
let referenceReturn = null;
let referenceMask = 'word';
function referenceControls() {
  const active = Boolean(
    referenceSession && referenceSession.index < referenceSession.words.length
  );
  $('reference-pick').disabled = busy || !signedIn() || !model;
  $('reference-day').disabled = busy || !referenceModel;
  $('reference-target').disabled = busy || !model;
  $('reference-add').disabled = busy || !model || !active;
  $('reference-next').disabled = busy || !active;
  $('reference-prev').disabled = busy || !referenceSession || referenceSession.index === 0;
  $('reference-mask').disabled = busy || !active;
}
function referenceApplyMask() {
  const hideWord = referenceMask === 'word';
  $('reference-word').hidden = hideWord;
  $('reference-word-mask').hidden = !hideWord;
  $('reference-meaning').hidden = !hideWord;
  $('reference-meaning-mask').hidden = hideWord;
  $('reference-mask').textContent = 'O · ' + (hideWord ? '영어 가림' : '한글 뜻 가림');
}
function referenceRender() {
  if (!referenceSession) return;
  const { words, index } = referenceSession;
  const word = words[index];
  $('reference-position').textContent = words.length
    ? Math.min(index + 1, words.length) + ' / ' + words.length
    : '0 / 0';
  $('reference-card').hidden = !word;
  $('reference-finish').hidden = Boolean(word);
  $('reference-finish').textContent = words.length
    ? '이 Day의 마지막 단어까지 확인했어요.'
    : '이 단어장에는 단어가 없습니다.';
  if (word) {
    $('reference-word').textContent = word.word || '단어 없음';
    $('reference-meaning').textContent = word.meaning || '뜻 없음';
    referenceApplyMask();
  }
  referenceControls();
}
function referenceFocus() {
  if (!referenceSession) return;
  $(
    referenceSession.index < referenceSession.words.length ? 'reference-card' : 'reference-finish'
  ).focus();
}
function referenceChangeDay() {
  if (!referenceModel) return;
  const book = $('reference-day').value;
  referenceSession = { book, words: referenceModel.words(book), index: 0 };
  $('reference-feedback').textContent = '';
  referenceRender();
}
function referenceShow() {
  const target = $('reference-target');
  const previousTarget = target.value;
  target.replaceChildren();
  const books = model.books();
  for (const book of books) {
    const option = document.createElement('option');
    option.value = book.id;
    option.textContent = book.name || '이름 없는 단어장';
    target.append(option);
  }
  target.value = books.some((book) => book.id === previousTarget)
    ? previousTarget
    : $('book').value;
  if (!referenceSession) referenceChangeDay();
  referenceRender();
  $('reference-dialog').showModal();
  referenceFocus();
}
function referencePick() {
  const wasOpen = $('reference-dialog').open;
  // Google Picker must be shown outside the native dialog's modal top layer.
  if (wasOpen) $('reference-dialog').close();
  return run(async () => {
    const selected = await picker('reference');
    if (!selected) return;
    if (selected.id === source?.id) throw Error('현재 편집 중인 DB와 다른 참고 DB를 선택하세요.');
    const before = await meta(selected.id);
    if (before.trashed || !before.name.toLowerCase().endsWith('.db'))
      throw Error('.db 파일을 선택하세요.');
    if (Number(before.size) > 30 * 1024 * 1024) throw Error('30MB 이하 DB를 선택하세요.');
    const bytes = new Uint8Array(
      await (
        await api('drive/v3/files/' + encodeURIComponent(before.id) + '?alt=media')
      ).arrayBuffer()
    );
    if (
      bytes.length > 30 * 1024 * 1024 ||
      new TextDecoder().decode(bytes.slice(0, 16)) !== 'SQLite format 3\0'
    ) {
      throw Error('지원하는 크기의 SQLite DB 파일을 선택하세요.');
    }
    const after = await meta(selected.id);
    if (before.version !== after.version)
      throw Error('다운로드 중 파일이 변경됐습니다. 다시 선택하세요.');
    const SQL = await sqlReady;
    const next = new VocatDB(SQL, bytes);
    const books = next.books();
    if (!books.length) {
      next.close();
      throw Error('참고 DB에 사용할 수 있는 단어장이 없습니다.');
    }
    if (referenceModel) referenceModel.close();
    referenceModel = next;
    $('reference-file-name').textContent = after.name;
    const days = $('reference-day');
    days.replaceChildren();
    for (const book of books) {
      const option = document.createElement('option');
      option.value = book.id;
      option.textContent = book.name || '이름 없는 단어장';
      days.append(option);
    }
    days.value = books[0].id;
    referenceChangeDay();
  }).then(() => {
    if (referenceModel && (wasOpen || referenceSession)) referenceShow();
  });
}
function referenceMove(step) {
  if (busy || !referenceSession) return false;
  const next = referenceSession.index + step;
  if (next < 0 || next > referenceSession.words.length) return false;
  referenceSession.index = next;
  $('reference-feedback').textContent = '';
  referenceRender();
  referenceFocus();
  return true;
}
function referenceAdd() {
  return run(async () => {
    if (!model || !referenceModel || !referenceSession) return;
    const word = referenceSession.words[referenceSession.index];
    if (!word) return;
    try {
      const result = model.importWord({
        source: referenceModel,
        sourceBook: referenceSession.book,
        id: word.id,
        book: $('reference-target').value,
      });
      if (result.added) {
        dirty = true;
        $('reference-feedback').textContent =
          word.word + ' · 내 단어장에 미암기로 추가했습니다. Enter로 다음 단어를 보세요.';
      } else {
        $('reference-feedback').textContent = '같은 단어와 뜻이 내 단어장에 이미 있습니다.';
      }
    } catch (error) {
      $('reference-feedback').textContent = '추가 실패 · ' + error.message;
      throw error;
    }
  }).then(referenceFocus);
}
$('reference-open').onclick = () => {
  if (busy || !model || !signedIn()) return;
  referenceReturn = document.activeElement;
  if (referenceModel) referenceShow();
  else return referencePick();
};
$('reference-pick').onclick = referencePick;
$('reference-day').onchange = referenceChangeDay;
$('reference-target').onchange = () => {
  $('reference-feedback').textContent = '';
};
$('reference-add').onclick = referenceAdd;
$('reference-next').onclick = () => referenceMove(1);
$('reference-prev').onclick = () => referenceMove(-1);
$('reference-mask').onclick = () => {
  if (busy || !referenceSession) return;
  referenceMask = referenceMask === 'word' ? 'meaning' : 'word';
  referenceApplyMask();
};
$('reference-close').onclick = () => $('reference-dialog').close();
$('reference-dialog').addEventListener('close', () => {
  render();
  if (referenceReturn?.isConnected && !referenceReturn.disabled) referenceReturn.focus();
  else $('reference-open').focus();
});

/* Keyboard-first workflows. Native Tab/Enter and browser shortcuts remain available. */
const KEY_PREF = 'vocat-keyboard-shortcuts-v1';
let shortcuts = true;
try {
  shortcuts = localStorage.getItem(KEY_PREF) !== 'off';
} catch {}
$('keyboard-shortcuts').checked = shortcuts;
$('keyboard-shortcuts').onchange = () => {
  shortcuts = $('keyboard-shortcuts').checked;
  try {
    localStorage.setItem(KEY_PREF, shortcuts ? 'on' : 'off');
  } catch {}
};
let helpReturn = null;
$('keyboard-help').onclick = () => {
  helpReturn = document.activeElement;
  $('keyboard-dialog').showModal();
  $('keyboard-close').focus();
};
$('keyboard-close').onclick = () => $('keyboard-dialog').close();
$('keyboard-dialog').addEventListener('close', () => {
  if (helpReturn?.isConnected && !helpReturn.disabled) helpReturn.focus();
  else $('keyboard-help').focus();
});
function activate(id) {
  const el = $(id);
  if (!el || el.disabled || el.hidden) return false;
  el.click();
  return true;
}
function focusControl(id) {
  const el = $(id);
  if (!el || el.disabled || el.hidden) return false;
  el.focus();
  return true;
}
function moveRow(event) {
  const buttons = Array.from($('rows').querySelectorAll('button.icon:not(.danger):not(:disabled)'));
  if (!buttons.length) return false;
  const pos = buttons.indexOf(event.target);
  if (event.target === $('search')) {
    buttons[0].focus();
    return true;
  }
  const next = pos + (event.key === 'ArrowUp' ? -1 : 1);
  if (pos < 0) return false;
  if (next < 0) $('search').focus();
  else if (next < buttons.length) buttons[next].focus();
  return true;
}
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat) return;
  const key = event.key,
    target = event.target;
  const exam = $('exam-dialog'),
    help = $('keyboard-dialog');
  // Ctrl+Enter provides an explicit skip/start action even when typing.
  if (exam.open) {
    if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && key === 'Enter') {
      const id = !$('exam-setup').hidden
        ? 'exam-start'
        : !$('exam-question').hidden && !$('exam-skip').hidden
          ? 'exam-skip'
          : null;
      if (id && activate(id)) event.preventDefault();
    }
    return;
  }
  if ($('merge-dialog').open) {
    if (key === 'Escape' && !busy) {
      event.preventDefault();
      $('merge-dialog').close();
    }
    return;
  }
  if ($('reference-dialog').open) {
    if (event.ctrlKey || event.altKey || event.metaKey || busy) return;
    if (key === 'Escape') {
      event.preventDefault();
      $('reference-dialog').close();
      return;
    }
    if (
      target?.isContentEditable ||
      target?.closest?.('input,select,textarea,[role="textbox"],[contenteditable="true"]')
    )
      return;
    if (shortcuts && (key.toLowerCase() === 'q' || event.code === 'KeyQ')) {
      event.preventDefault();
      referenceAdd();
    } else if (shortcuts && (key.toLowerCase() === 'o' || event.code === 'KeyO')) {
      event.preventDefault();
      activate('reference-mask');
    } else if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault();
      referenceMove(key === 'ArrowLeft' ? -1 : 1);
    } else if (key === 'Enter' && !target?.closest?.('button')) {
      event.preventDefault();
      referenceMove(1);
    }
    return;
  }
  if ($('slide-dialog').open) {
    if (event.ctrlKey || event.altKey || event.metaKey || busy) return;
    if (key === 'Escape') {
      event.preventDefault();
      $('slide-dialog').close();
      return;
    }
    if (
      target?.isContentEditable ||
      target?.closest?.('input,select,textarea,[role="textbox"],[contenteditable="true"]')
    )
      return;
    if (shortcuts && (key.toLowerCase() === 'o' || event.code === 'KeyO')) {
      event.preventDefault();
      slideToggleMask();
      return;
    }
    // Use physical keys as well so the same shortcuts work with a Korean keyboard layout.
    const classifyKeys = { q: 0, w: -1, e: 1, KeyQ: 0, KeyW: -1, KeyE: 1 };
    const command = Object.hasOwn(classifyKeys, event.code) ? event.code : key.toLowerCase();
    if (shortcuts && Object.hasOwn(classifyKeys, command)) {
      event.preventDefault();
      slideClassify(classifyKeys[command]);
      return;
    }
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      event.preventDefault();
      slideMove(key === 'ArrowLeft' ? -1 : 1);
    } else if ((key === 'Enter' || key === ' ') && !target?.closest?.('button')) {
      event.preventDefault();
      slideMove(1);
    }
    return;
  }
  if (help.open || event.ctrlKey || event.altKey || event.metaKey) return;
  if (
    key === 'Escape' &&
    !event.shiftKey &&
    [$('word'), $('meaning'), $('search')].includes(target)
  ) {
    event.preventDefault();
    $('keyboard-help').focus();
    return;
  }
  if (target === $('word') && key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('meaning').focus();
    return;
  }
  if (
    (target === $('search') && (key === 'ArrowDown' || key === 'Enter')) ||
    (target?.matches?.('#rows button.icon:not(.danger)') &&
      (key === 'ArrowDown' || key === 'ArrowUp'))
  ) {
    if (!event.shiftKey && moveRow(event)) event.preventDefault();
    return;
  }
  if (
    !shortcuts ||
    target?.isContentEditable ||
    target?.closest?.('input,select,textarea,[role="textbox"],[contenteditable="true"]') ||
    (event.shiftKey && key !== '?')
  )
    return;
  const actions = {
    '?': () => activate('keyboard-help'),
    '/': () => focusControl('search'),
    b: () => focusControl('book'),
    n: () => {
      if (!model || busy) return false;
      if (editing !== null && !confirm('현재 단어 수정을 취소하고 새 단어를 입력할까요?'))
        return true;
      if (editing !== null) reset();
      return focusControl('word');
    },
    t: () => activate('exam-open'),
    s: () => activate('slide-open'),
    r: () => activate('reference-open'),
    m: () => activate('merge-open'),
    o: () => activate('local-open'),
    g: () => activate('login'),
    f: () => activate('folder'),
    d: () => activate('drive-open'),
    x: () => activate('export'),
    h: () => {
      if (busy) return false;
      $('settings').open = true;
      $('settings').querySelector('summary').focus();
      return true;
    },
  };
  if (
    Object.prototype.hasOwnProperty.call(
      actions,
      event.code === 'KeyS' ? 's' : key.toLowerCase()
    ) &&
    actions[event.code === 'KeyS' ? 's' : key.toLowerCase()]()
  )
    event.preventDefault();
});

render();

/*
  Mess Calculator Supabase Backend Bridge
  --------------------------------------
  Drop-in script for your existing single-file HTML app.

  Required before this file:
    <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
    <script>
      window.MESS_BACKEND_CONFIG = {
        url: "PASTE_SUPABASE_PROJECT_URL",
        anonKey: "PASTE_SUPABASE_ANON_KEY"
      };
    </script>

  This bridge keeps your existing localStorage app working, but syncs the main
  app state to Supabase so every member uses the same shared mess data.
*/
(function () {
  const ACTIVE_MESS_KEY = 'hec_supabase_active_mess_id';
  const BACKEND_MODE_KEY = 'hec_supabase_backend_enabled';

  const Bridge = {
    client: null,
    enabled: true,
    activeMessId: localStorage.getItem(ACTIVE_MESS_KEY) || '',
    appVersion: 0,
    saveTimer: null,
    saveInProgress: false,
    lastPayload: null,
    channel: null
  };

  function cfg() {
    return window.MESS_BACKEND_CONFIG || {};
  }

  function isConfigured() {
    const c = cfg();
    return !!(c.url && c.anonKey && !String(c.url).includes('PASTE_') && !String(c.anonKey).includes('PASTE_'));
  }

  function show(message) {
    if (typeof toast === 'function') toast(message);
    else console.log(message);
  }

  function backendLog() {
    console.log('[Mess Supabase]', ...arguments);
  }

  function getSupabaseClient() {
    if (!isConfigured()) return null;
    if (Bridge.client) return Bridge.client;
    if (!window.supabase || !window.supabase.createClient) {
      show('Supabase CDN missing. Add @supabase/supabase-js CDN before backend bridge.');
      return null;
    }
    Bridge.client = window.supabase.createClient(cfg().url, cfg().anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    });
    return Bridge.client;
  }

  function normalizeCode(value) {
    if (typeof normalizeMessCode === 'function') return normalizeMessCode(value);
    return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  }

  function normalizeIdentifierForBackend(value) {
    const raw = String(value || '').trim().toLowerCase();
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw);
    if (emailOk) return { email: raw, display: value, phone: '' };

    // Phone fallback: works only when email confirmation is OFF, because this is a virtual email.
    const digits = String(value || '').replace(/[^0-9]/g, '');
    if (digits.length >= 6) {
      return { email: `${digits}@mess.local`, display: value, phone: digits };
    }
    return { email: raw, display: value, phone: '' };
  }

  function readRegisterForm() {
    const name = document.getElementById('registerName')?.value.trim() || '';
    const identifierRaw = document.getElementById('registerIdentifier')?.value || '';
    const authId = normalizeIdentifierForBackend(identifierRaw);
    const password = document.getElementById('registerPassword')?.value || '';
    const confirmPassword = document.getElementById('registerConfirmPassword')?.value || '';
    const role = document.getElementById('registerRole')?.value === 'moderator' ? 'moderator' : 'member';
    const messName = document.getElementById('registerMessName')?.value.trim() || '';
    const messCode = normalizeCode(document.getElementById('registerMessCode')?.value || '');
    return { name, identifierRaw, email: authId.email, phone: authId.phone, password, confirmPassword, role, messName, messCode };
  }

  function readLoginForm() {
    const identifierRaw = document.getElementById('loginIdentifier')?.value || '';
    const authId = normalizeIdentifierForBackend(identifierRaw);
    const password = document.getElementById('loginPassword')?.value || '';
    return { identifierRaw, email: authId.email, phone: authId.phone, password };
  }

  function ensureLocalMirror(payload, authUser) {
    if (!payload || !payload.mess || !payload.member || !authUser) return null;
    const mess = payload.mess;
    const member = payload.member;

    const localMess = {
      id: mess.id,
      name: mess.name,
      code: mess.mess_code,
      moderatorUserId: mess.owner_id,
      createdAt: mess.created_at,
      server: true
    };

    let messes = typeof getAuthMesses === 'function' ? getAuthMesses() : [];
    const messIndex = messes.findIndex(m => m.id === localMess.id);
    if (messIndex >= 0) messes[messIndex] = { ...messes[messIndex], ...localMess };
    else messes.push(localMess);
    if (typeof saveAuthMesses === 'function') saveAuthMesses(messes);

    let users = typeof getAuthUsers === 'function' ? getAuthUsers() : [];
    const localUser = {
      id: authUser.id,
      name: member.display_name || authUser.user_metadata?.full_name || authUser.email,
      identifier: authUser.email,
      displayIdentifier: authUser.email,
      passwordHash: 'supabase-managed',
      role: member.role || 'member',
      messId: mess.id,
      messCode: mess.mess_code,
      messName: mess.name,
      createdAt: member.created_at || new Date().toISOString(),
      server: true
    };
    const userIndex = users.findIndex(u => u.id === localUser.id || u.identifier === localUser.identifier);
    if (userIndex >= 0) users[userIndex] = { ...users[userIndex], ...localUser };
    else users.push(localUser);

    // Mirror all backend members as lightweight local users so syncRegisteredUsersToMembers can add them to app.members.
    (payload.members || []).forEach(mm => {
      if (!mm.user_id) return;
      const mirrored = {
        id: mm.user_id,
        name: mm.display_name,
        identifier: `${mm.user_id}@member.local`,
        displayIdentifier: mm.phone || mm.display_name,
        passwordHash: 'supabase-managed',
        role: mm.role || 'member',
        messId: mess.id,
        messCode: mess.mess_code,
        messName: mess.name,
        createdAt: mm.created_at,
        server: true
      };
      const idx = users.findIndex(u => u.id === mirrored.id);
      if (idx >= 0) users[idx] = { ...users[idx], ...mirrored };
      else users.push(mirrored);
    });
    if (typeof saveAuthUsers === 'function') saveAuthUsers(users);

    localStorage.setItem(AUTH_CURRENT_USER_KEY, JSON.stringify({ id: localUser.id, identifier: localUser.identifier }));
    localStorage.setItem(ROLE_KEY, localUser.role);
    Bridge.activeMessId = mess.id;
    localStorage.setItem(ACTIVE_MESS_KEY, mess.id);
    return localUser;
  }

  function getAppObject() {
    try { return app; } catch (e) { return null; }
  }

  function setAppObject(nextApp) {
    try {
      if (nextApp && typeof nextApp === 'object' && Object.keys(nextApp).length) {
        app = { ...getDefaultApp(), ...nextApp };
        if (!app.months) app.months = {};
        if (!app.currentFullDate && typeof todayISO === 'function') app.currentFullDate = todayISO();
        if (!app.currentMonth && app.currentFullDate) app.currentMonth = app.currentFullDate.slice(0, 7);
        if (typeof normalizePersistedMonthData === 'function') normalizePersistedMonthData();
      }
    } catch (error) {
      console.error(error);
    }
  }

  function mapBackendMemberToLocalMember(mm, idx) {
    const maps = typeof getDefaultMemberBillMaps === 'function' ? getDefaultMemberBillMaps() : { billSelections: {}, billPercentages: {}, billCustoms: {} };
    return {
      localId: `supabase_${mm.id}`,
      serverMemberId: mm.id,
      authUserId: mm.user_id,
      authIdentifier: mm.user_id || '',
      authRole: mm.role || 'member',
      authName: mm.display_name,
      autoAddedFromRegistration: true,
      name: mm.display_name || `Member ${idx + 1}`,
      room: '',
      rent: 0,
      mealAmount: 0,
      mealType: 'auto',
      reminderDate: '',
      notes: '',
      joinDate: mm.join_date || '',
      leaveDate: mm.leave_date || '',
      openingBalance: parseFloat(mm.opening_balance || 0) || 0,
      ...maps,
      paidAmount: 0,
      paymentHistory: []
    };
  }

  function getMemberServerId(localMember, idx) {
    if (!localMember) return '';
    if (localMember.serverMemberId) return localMember.serverMemberId;
    const members = Bridge.lastPayload?.members || [];
    const byUser = members.find(mm => mm.user_id && localMember.authUserId && mm.user_id === localMember.authUserId);
    if (byUser) return byUser.id;
    const byName = members.find(mm => String(mm.display_name || '').trim().toLowerCase() === String(localMember.name || '').trim().toLowerCase());
    if (byName) return byName.id;
    return '';
  }

  function getCurrentServerMember() {
    return Bridge.lastPayload?.member || null;
  }

  function mergeBackendMembersIntoApp(payload) {
    if (!payload || !Array.isArray(payload.members)) return;
    const current = getAppObject();
    if (!current || typeof monthData !== 'function') return;
    const list = members();
    payload.members.forEach((mm, idx) => {
      let existing = list.find(m => m.serverMemberId === mm.id || (m.authUserId && mm.user_id && m.authUserId === mm.user_id));
      if (!existing) {
        existing = list.find(m => String(m.name || '').trim().toLowerCase() === String(mm.display_name || '').trim().toLowerCase());
      }
      if (existing) {
        existing.serverMemberId = mm.id;
        existing.authUserId = mm.user_id;
        existing.authRole = mm.role || existing.authRole;
        existing.authName = mm.display_name || existing.authName;
        if (!existing.name || existing.autoAddedFromRegistration) existing.name = mm.display_name || existing.name;
        if (typeof ensureMemberBillDefaults === 'function') ensureMemberBillDefaults(existing, list.indexOf(existing));
      } else {
        list.push(mapBackendMemberToLocalMember(mm, idx));
      }
    });
  }

  function mergeBackendRequestsIntoApp(payload) {
    if (!payload || typeof monthData !== 'function') return;
    const md = monthData();
    if (!Array.isArray(md.paymentRequests)) md.paymentRequests = [];
    if (!Array.isArray(md.disputes)) md.disputes = [];

    const memberRows = payload.members || [];
    const memberNameById = new Map(memberRows.map(mm => [mm.id, mm.display_name]));
    const localMembers = typeof members === 'function' ? members() : [];

    function findLocalMemberIndexByServerId(serverId) {
      const idx = localMembers.findIndex(m => m.serverMemberId === serverId);
      if (idx >= 0) return idx;
      const name = memberNameById.get(serverId) || '';
      return localMembers.findIndex(m => String(m.name || '').trim().toLowerCase() === String(name).trim().toLowerCase());
    }

    (payload.payment_requests || []).forEach(pr => {
      const idx = findLocalMemberIndexByServerId(pr.member_id);
      const m = localMembers[idx];
      const localReq = {
        id: pr.id,
        serverId: pr.id,
        memberIndex: idx >= 0 ? idx : 0,
        memberKey: m && typeof getMemberMealKey === 'function' ? getMemberMealKey(m, idx) : String(pr.member_id),
        memberName: memberNameById.get(pr.member_id) || m?.name || 'Member',
        amount: parseFloat(pr.amount || 0),
        date: pr.created_at ? String(pr.created_at).slice(0, 10) : (typeof todayISO === 'function' ? todayISO() : ''),
        method: pr.method || 'Cash',
        note: pr.note || pr.trx_id || '',
        proof: pr.proof_url || '',
        status: pr.status || 'pending',
        createdAt: pr.created_at,
        submittedBy: 'Supabase'
      };
      const existing = md.paymentRequests.find(x => x.serverId === pr.id || x.id === pr.id);
      if (existing) Object.assign(existing, localReq);
      else md.paymentRequests.unshift(localReq);
    });

    (payload.disputes || []).forEach(d => {
      const idx = findLocalMemberIndexByServerId(d.member_id);
      const m = localMembers[idx];
      const localDispute = {
        id: d.id,
        serverId: d.id,
        memberIndex: idx >= 0 ? idx : 0,
        memberKey: m && typeof getMemberMealKey === 'function' ? getMemberMealKey(m, idx) : String(d.member_id),
        memberName: memberNameById.get(d.member_id) || m?.name || 'Member',
        type: d.issue_type || 'General',
        date: d.issue_date || (d.created_at ? String(d.created_at).slice(0, 10) : ''),
        details: d.description || d.title || '',
        status: d.status || 'pending',
        createdAt: d.created_at,
        submittedBy: 'Supabase'
      };
      const existing = md.disputes.find(x => x.serverId === d.id || x.id === d.id);
      if (existing) Object.assign(existing, localDispute);
      else md.disputes.unshift(localDispute);
    });
  }

  async function getPayload(messId) {
    const sb = getSupabaseClient();
    if (!sb) throw new Error('Supabase not configured');
    const { data, error } = await sb.rpc('get_mess_payload', { p_mess_id: messId });
    if (error) throw error;
    return data;
  }

  async function enterMessFromPayload(payload, authUser, welcome) {
    Bridge.lastPayload = payload;
    Bridge.appVersion = payload.app_version || 0;
    const localUser = ensureLocalMirror(payload, authUser);
    if (!localUser) throw new Error('Could not create local session mirror');

    if (typeof setCurrentUser === 'function') setCurrentUser(localUser, false);
    else {
      currentUser = localUser;
      currentRole = localUser.role;
    }

    if (payload.app_state && Object.keys(payload.app_state).length) {
      setAppObject(payload.app_state);
    }

    mergeBackendMembersIntoApp(payload);
    mergeBackendRequestsIntoApp(payload);

    if (typeof calculateShares === 'function') calculateShares(false);
    if (typeof renderAll === 'function') renderAll(false);
    if (typeof updateAuthUI === 'function') updateAuthUI();
    if (typeof applyRoleUI === 'function') applyRoleUI();
    if (welcome) show(`Online login successful. Mess PIN: ${payload.mess?.mess_code || ''}`);

    startRealtime(payload.mess.id);
    return localUser;
  }

  async function loadRemoteState(showOk) {
    if (!Bridge.activeMessId) return;
    try {
      const sb = getSupabaseClient();
      const { data: userData } = await sb.auth.getUser();
      if (!userData.user) return;
      const payload = await getPayload(Bridge.activeMessId);
      await enterMessFromPayload(payload, userData.user, false);
      if (showOk) show('Cloud data loaded.');
    } catch (error) {
      console.error(error);
      show(`Cloud load failed: ${error.message}`);
    }
  }

  async function saveRemoteStateNow(showOk) {
    const sb = getSupabaseClient();
    const currentApp = getAppObject();
    if (!sb || !currentApp || !Bridge.activeMessId) return;
    if (typeof isModerator === 'function' && !isModerator()) return; // safe: only moderator saves main app state
    if (Bridge.saveInProgress) return;
    Bridge.saveInProgress = true;
    try {
      const { data, error } = await sb.rpc('save_mess_app_state', {
        p_mess_id: Bridge.activeMessId,
        p_app_state: currentApp,
        p_client_version: Bridge.appVersion || null
      });
      if (error) throw error;
      Bridge.appVersion = data?.version || Bridge.appVersion;
      const indicator = document.getElementById('saveIndicator');
      if (indicator) indicator.textContent = `Cloud saved v${Bridge.appVersion}`;
      if (showOk) show('☁️ Cloud saved');
    } catch (error) {
      console.error(error);
      const indicator = document.getElementById('saveIndicator');
      if (indicator) indicator.textContent = 'Cloud save failed';
      show(`Cloud save failed: ${error.message}`);
    } finally {
      Bridge.saveInProgress = false;
    }
  }

  function queueRemoteSave() {
    if (!Bridge.enabled) return;
    clearTimeout(Bridge.saveTimer);
    Bridge.saveTimer = setTimeout(() => saveRemoteStateNow(false), 900);
  }

  function startRealtime(messId) {
    const sb = getSupabaseClient();
    if (!sb || !messId) return;
    if (Bridge.channel) sb.removeChannel(Bridge.channel);
    Bridge.channel = sb
      .channel(`mess-${messId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'mess_app_states', filter: `mess_id=eq.${messId}` }, () => {
        // Do not auto-replace while moderator is editing; reload for members.
        if (typeof isModerator === 'function' && isModerator()) return;
        loadRemoteState(false);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payment_requests', filter: `mess_id=eq.${messId}` }, () => loadRemoteState(false))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'disputes', filter: `mess_id=eq.${messId}` }, () => loadRemoteState(false))
      .subscribe();
  }

  async function uploadProofFile(file) {
    const sb = getSupabaseClient();
    if (!file || !Bridge.activeMessId || !sb) return '';
    const { data: userData } = await sb.auth.getUser();
    const userId = userData.user?.id;
    if (!userId) throw new Error('Login required for file upload');
    const cleanName = String(file.name || 'proof').replace(/[^a-zA-Z0-9._-]/g, '_');
    const path = `${Bridge.activeMessId}/${userId}/${Date.now()}_${cleanName}`;
    const { error } = await sb.storage.from('payment-proofs').upload(path, file, { upsert: false });
    if (error) throw error;
    const { data, error: signedError } = await sb.storage.from('payment-proofs').createSignedUrl(path, 60 * 60 * 24 * 30);
    if (signedError) throw signedError;
    return data.signedUrl;
  }

  async function backendRegisterUser() {
    const sb = getSupabaseClient();
    if (!sb) return show('Supabase config missing. Paste URL and anon key first.');
    const form = readRegisterForm();
    if (!form.name) return show('Please enter your name.');
    if (!form.email || !form.email.includes('@')) return show('Please enter a valid email or phone.');
    if (!form.password || form.password.length < 6) return show('Password minimum 6 characters.');
    if (form.password !== form.confirmPassword) return show('Password and confirm password do not match.');
    if (form.role === 'moderator' && !form.messName) return show('Please enter mess name.');
    if (form.role === 'member' && form.messCode.length !== 8) return show('Please enter 8 character Mess PIN.');

    const btn = document.querySelector('#authRegisterPanel .auth-submit-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Creating online account...'; }
    try {
      const { data: signData, error: signError } = await sb.auth.signUp({
        email: form.email,
        password: form.password,
        options: { data: { full_name: form.name, phone: form.phone || form.identifierRaw } }
      });
      if (signError) throw signError;
      if (!signData.user) throw new Error('Signup failed');

      // If email confirmation is ON, signData.session can be null. The user must confirm email then login.
      if (!signData.session) {
        show('Account created. Please confirm email, then login. For phone-only/fake email testing, turn OFF Confirm email in Supabase Auth settings.');
        return;
      }

      let rpcResult;
      if (form.role === 'moderator') {
        rpcResult = await sb.rpc('create_mess', {
          p_mess_name: form.messName,
          p_display_name: form.name,
          p_phone: form.phone || form.identifierRaw
        });
      } else {
        rpcResult = await sb.rpc('join_mess', {
          p_mess_code: form.messCode,
          p_display_name: form.name,
          p_phone: form.phone || form.identifierRaw
        });
      }
      if (rpcResult.error) throw rpcResult.error;

      const payload = await getPayload(rpcResult.data.mess.id);
      await enterMessFromPayload(payload, signData.user, true);
      if (form.role === 'moderator') await saveRemoteStateNow(false);

      ['registerName', 'registerIdentifier', 'registerPassword', 'registerConfirmPassword', 'registerMessName', 'registerMessCode'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
      if (form.role === 'moderator') show(`Registration successful. Your Mess PIN: ${rpcResult.data.mess.mess_code}`);
    } catch (error) {
      console.error(error);
      show(`Registration failed: ${error.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Registration'; }
    }
  }

  async function backendLoginUser() {
    const sb = getSupabaseClient();
    if (!sb) return show('Supabase config missing. Paste URL and anon key first.');
    const form = readLoginForm();
    if (!form.email || !form.password) return show('Enter email/phone and password.');
    const btn = document.querySelector('#authLoginPanel .auth-submit-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Online login...'; }
    try {
      const { data, error } = await sb.auth.signInWithPassword({ email: form.email, password: form.password });
      if (error) throw error;
      const { data: messList, error: listError } = await sb.rpc('get_my_messes');
      if (listError) throw listError;
      if (!Array.isArray(messList) || !messList.length) throw new Error('No mess membership found. Register or join a mess first.');

      const preferred = Bridge.activeMessId ? messList.find(x => x.mess?.id === Bridge.activeMessId) : null;
      const selected = preferred || messList[0];
      const payload = await getPayload(selected.mess.id);
      await enterMessFromPayload(payload, data.user, true);
      const pw = document.getElementById('loginPassword');
      if (pw) pw.value = '';
    } catch (error) {
      console.error(error);
      show(`Login failed: ${error.message}`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Login'; }
    }
  }

  async function backendLogoutUser() {
    const sb = getSupabaseClient();
    try { if (sb) await sb.auth.signOut(); } catch (e) { console.error(e); }
    if (Bridge.channel && sb) sb.removeChannel(Bridge.channel);
    Bridge.channel = null;
    Bridge.lastPayload = null;
    if (typeof originalLogoutUser === 'function') originalLogoutUser();
    else if (typeof logoutUser === 'function' && logoutUser !== backendLogoutUser) logoutUser();
  }

  function getSelectedLocalMember(selectId) {
    const idx = parseInt(document.getElementById(selectId)?.value, 10);
    const list = typeof members === 'function' ? members() : [];
    const selected = list[idx];
    return { idx, member: selected, list };
  }

  function localIndexForCurrentServerMember() {
    const serverMember = getCurrentServerMember();
    const list = typeof members === 'function' ? members() : [];
    if (!serverMember) return 0;
    const idx = list.findIndex(m => m.serverMemberId === serverMember.id || (m.authUserId && m.authUserId === serverMember.user_id));
    return idx >= 0 ? idx : 0;
  }

  async function backendSubmitPaymentRequest() {
    const sb = getSupabaseClient();
    if (!sb || !Bridge.activeMessId) return show('Cloud not connected. Login first.');
    try {
      const selected = getSelectedLocalMember('proPaymentMember');
      const localMember = selected.member;
      const serverMember = getCurrentServerMember();
      let memberId = getMemberServerId(localMember, selected.idx);
      if (typeof isModerator === 'function' && !isModerator()) memberId = serverMember?.id;
      const amount = parseFloat(document.getElementById('proPaymentAmount')?.value);
      if (!memberId || isNaN(amount) || amount <= 0) return show('Select member and valid amount.');
      const file = document.getElementById('proPaymentProof')?.files?.[0];
      const proofUrl = file ? await uploadProofFile(file) : '';
      const { data, error } = await sb.rpc('submit_payment_request', {
        p_mess_id: Bridge.activeMessId,
        p_member_id: memberId,
        p_month_key: app.currentMonth,
        p_amount: amount,
        p_method: document.getElementById('proPaymentMethod')?.value || 'Cash',
        p_trx_id: '',
        p_note: document.getElementById('proPaymentNote')?.value.trim() || '',
        p_proof_url: proofUrl
      });
      if (error) throw error;
      await loadRemoteState(false);
      ['proPaymentAmount', 'proPaymentNote'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
      const pf = document.getElementById('proPaymentProof'); if (pf) pf.value = '';
      show(data.status === 'approved' ? '✅ Payment added in cloud' : '⏳ Payment request sent to moderator');
    } catch (error) {
      console.error(error);
      show(`Payment request failed: ${error.message}`);
    }
  }

  async function backendReviewPaymentRequest(id, status) {
    const sb = getSupabaseClient();
    if (!sb) return show('Cloud not connected.');
    try {
      const { data, error } = await sb.rpc('review_payment_request', {
        p_request_id: id,
        p_status: status,
        p_moderator_note: ''
      });
      if (error) throw error;

      // Keep old app calculation behavior: when approved, add payment into current app state then save cloud state.
      if (status === 'approved' && typeof applyApprovedPaymentRequest === 'function') {
        const req = (monthData().paymentRequests || []).find(x => x.id === id || x.serverId === id);
        if (req) applyApprovedPaymentRequest(req);
        if (typeof renderAll === 'function') renderAll();
        queueRemoteSave();
      }
      await loadRemoteState(false);
      show(status === 'approved' ? '✅ Payment approved' : '❌ Payment rejected');
    } catch (error) {
      console.error(error);
      show(`Review failed: ${error.message}`);
    }
  }

  async function backendSubmitDisputeRequest() {
    const sb = getSupabaseClient();
    if (!sb || !Bridge.activeMessId) return show('Cloud not connected. Login first.');
    try {
      const selected = getSelectedLocalMember('proDisputeMember');
      const serverMember = getCurrentServerMember();
      let memberId = getMemberServerId(selected.member, selected.idx);
      if (typeof isModerator === 'function' && !isModerator()) memberId = serverMember?.id;
      const details = document.getElementById('proDisputeText')?.value.trim() || '';
      if (!memberId || !details) return show('Select member and write details.');
      const { error } = await sb.rpc('submit_dispute', {
        p_mess_id: Bridge.activeMessId,
        p_member_id: memberId,
        p_month_key: app.currentMonth,
        p_issue_type: document.getElementById('proDisputeType')?.value || 'Other',
        p_issue_date: document.getElementById('proDisputeDate')?.value || null,
        p_title: 'Correction request',
        p_description: details
      });
      if (error) throw error;
      const ta = document.getElementById('proDisputeText'); if (ta) ta.value = '';
      await loadRemoteState(false);
      show('📝 Correction request sent');
    } catch (error) {
      console.error(error);
      show(`Correction request failed: ${error.message}`);
    }
  }

  async function backendReviewDispute(id, status) {
    const sb = getSupabaseClient();
    if (!sb) return show('Cloud not connected.');
    try {
      const finalStatus = status === 'approved' ? 'approved' : status;
      const { error } = await sb.rpc('review_dispute', {
        p_dispute_id: id,
        p_status: finalStatus,
        p_moderator_note: ''
      });
      if (error) throw error;
      await loadRemoteState(false);
      show(finalStatus === 'rejected' ? 'Request rejected' : 'Request approved/resolved');
    } catch (error) {
      console.error(error);
      show(`Request review failed: ${error.message}`);
    }
  }

  function installOverrides() {
    if (!isConfigured()) {
      backendLog('Backend bridge loaded, but config is missing. It will stay in local mode.');
      return;
    }

    // Save originals once.
    if (!window.originalLogoutUser && typeof logoutUser === 'function') window.originalLogoutUser = logoutUser;
    if (!window.originalSaveToLocal && typeof saveToLocal === 'function') window.originalSaveToLocal = saveToLocal;

    if (typeof registerUser === 'function') registerUser = backendRegisterUser;
    window.registerUser = backendRegisterUser;

    if (typeof loginUser === 'function') loginUser = backendLoginUser;
    window.loginUser = backendLoginUser;

    if (typeof logoutUser === 'function') logoutUser = backendLogoutUser;
    window.logoutUser = backendLogoutUser;

    if (typeof saveToLocal === 'function') {
      saveToLocal = function (showToast = true) {
        window.originalSaveToLocal(showToast);
        queueRemoteSave();
      };
      window.saveToLocal = saveToLocal;
    }

    if (typeof submitProPaymentRequest === 'function') {
      submitProPaymentRequest = backendSubmitPaymentRequest;
      window.submitProPaymentRequest = backendSubmitPaymentRequest;
    }
    if (typeof approvePaymentRequest === 'function') {
      approvePaymentRequest = function (id) { return backendReviewPaymentRequest(id, 'approved'); };
      window.approvePaymentRequest = approvePaymentRequest;
    }
    if (typeof rejectPaymentRequest === 'function') {
      rejectPaymentRequest = function (id) { return backendReviewPaymentRequest(id, 'rejected'); };
      window.rejectPaymentRequest = rejectPaymentRequest;
    }
    if (typeof submitDisputeRequest === 'function') {
      submitDisputeRequest = backendSubmitDisputeRequest;
      window.submitDisputeRequest = backendSubmitDisputeRequest;
    }
    if (typeof setDisputeStatus === 'function') {
      setDisputeStatus = function (id, status) { return backendReviewDispute(id, status); };
      window.setDisputeStatus = setDisputeStatus;
    }

    backendLog('Backend bridge installed.');
  }

  async function bootFromExistingSession() {
    const sb = getSupabaseClient();
    if (!sb) return;
    try {
      const { data } = await sb.auth.getSession();
      if (!data.session?.user) return;
      const { data: messList, error } = await sb.rpc('get_my_messes');
      if (error) throw error;
      if (!Array.isArray(messList) || !messList.length) return;
      const preferred = Bridge.activeMessId ? messList.find(x => x.mess?.id === Bridge.activeMessId) : null;
      const selected = preferred || messList[0];
      const payload = await getPayload(selected.mess.id);
      await enterMessFromPayload(payload, data.session.user, false);
      show('☁️ Cloud session restored');
    } catch (error) {
      console.error(error);
    }
  }

  Bridge.load = loadRemoteState;
  Bridge.save = saveRemoteStateNow;
  Bridge.queueSave = queueRemoteSave;
  Bridge.getMemberServerId = getMemberServerId;
  Bridge.installOverrides = installOverrides;

  window.MessSupabaseBridge = Bridge;

  // Install immediately after the original app script loads.
  installOverrides();

  // Existing app init runs first because it registered its DOMContentLoaded listener before this script.
  document.addEventListener('DOMContentLoaded', function () {
    setTimeout(bootFromExistingSession, 250);
  });
})();

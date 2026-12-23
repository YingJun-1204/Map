<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api.js';

const props = defineProps({
  mode: { type: String, default: 'login' }, // 'login' | 'register' | 'reset' | 'local-reset'
  emailEnabled: { type: Boolean, default: false },
  demoEnabled: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
});
const emit = defineEmits(['close', 'submit', 'switch', 'demo']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const modeOf = (m) => {
  if (m === 'register') return 'register';
  if (m === 'reset') return 'reset';
  if (m === 'local-reset') return 'local-reset';
  return 'login';
};

const tab = ref(modeOf(props.mode));
const username = ref(''); // 登录账号（网页版：邮箱；本地版：用户名）
const email = ref('');
const code = ref('');
const password = ref('');
const confirmPassword = ref('');
const localError = ref('');
const codeBusy = ref(false);
const codeSent = ref(false);
const codeMessage = ref('');
const codeCooldown = ref(0);
let codeTimer = null;

function clearCooldown() {
  clearInterval(codeTimer);
  codeTimer = null;
  codeCooldown.value = 0;
}

function resetForm() {
  username.value = '';
  email.value = '';
  code.value = '';
  password.value = '';
  confirmPassword.value = '';
  localError.value = '';
  codeSent.value = false;
  codeMessage.value = '';
  clearCooldown();
}

watch(() => props.mode, (m) => {
  tab.value = modeOf(m);
  resetForm();
});

onBeforeUnmount(clearCooldown);

function switchTab(t) {
  if (props.busy || tab.value === t) return;
  tab.value = t;
  localError.value = '';
  codeSent.value = false;
  codeMessage.value = '';
  emit('switch', t);
}

function startCooldown(seconds) {
  clearInterval(codeTimer);
  codeCooldown.value = Math.max(1, Math.round(seconds));
  codeTimer = setInterval(() => {
    codeCooldown.value -= 1;
    if (codeCooldown.value <= 0) {
      codeCooldown.value = 0;
      clearInterval(codeTimer);
      codeTimer = null;
    }
  }, 1000);
}

async function sendCode(purpose) {
  localError.value = '';
  if (props.busy || codeBusy.value || codeCooldown.value > 0) return;
  const addr = email.value.trim();
  if (!EMAIL_RE.test(addr)) { localError.value = '请输入正确的邮箱地址'; return; }
  codeBusy.value = true;
  try {
    if (purpose === 'register') await api.registerCode(addr);
    else await api.resetCode(addr);
    codeSent.value = true;
    codeMessage.value = `验证码已发送至 ${addr}，10 分钟内有效，请查收邮箱（也看看垃圾箱）。`;
    startCooldown(60);
  } catch (e) {
    localError.value = e.message || '验证码发送失败，请稍后再试';
    if (e.status === 429) {
      const sec = Number((/(\d+)\s*秒/.exec(e.message || '') || [])[1]);
      startCooldown(sec > 0 ? sec : 60);
    }
  } finally {
    codeBusy.value = false;
  }
}

function validateEmailInput() {
  const addr = email.value.trim();
  if (!addr) { localError.value = '请输入邮箱'; return ''; }
  if (!EMAIL_RE.test(addr)) { localError.value = '请输入正确的邮箱地址'; return ''; }
  return addr;
}

function validateNewPassword() {
  if (!password.value) { localError.value = '请输入密码'; return false; }
  if (password.value.length < 6) { localError.value = '密码至少需要 6 位'; return false; }
  if (password.value.length > 72) { localError.value = '密码不能超过 72 位'; return false; }
  if (password.value !== confirmPassword.value) { localError.value = '两次输入的密码不一致'; return false; }
  return true;
}

function submit() {
  localError.value = '';

  if (tab.value === 'login') {
    const id = username.value.trim();
    if (!id) { localError.value = props.emailEnabled ? '请输入邮箱' : '请输入用户名'; return; }
    if (props.emailEnabled && !EMAIL_RE.test(id) && !(props.demoEnabled && id === 'demo')) {
      localError.value = '请输入正确的邮箱地址或体验账号 demo';
      return;
    }
    if (!password.value) { localError.value = '请输入密码'; return; }
    emit('submit', { mode: 'login', identifier: id, password: password.value });
    return;
  }

  if (tab.value === 'register') {
    if (props.emailEnabled) {
      const addr = validateEmailInput();
      if (!addr) return;
      const c = code.value.trim();
      if (!/^\d{6}$/.test(c)) { localError.value = '请输入 6 位邮箱验证码'; return; }
      if (!validateNewPassword()) return;
      emit('submit', { mode: 'register', email: addr, code: c, password: password.value });
      return;
    }
    // 桌面本地版：用户名注册，无需邮箱
    const u = username.value.trim();
    if (!u) { localError.value = '请输入用户名'; return; }
    if (!/^[\w\u4e00-\u9fa5]{2,20}$/.test(u)) { localError.value = '用户名需为 2–20 位中文、字母、数字或下划线'; return; }
    if (!validateNewPassword()) return;
    emit('submit', { mode: 'register', username: u, password: password.value });
    return;
  }

  if (tab.value === 'reset') {
    const addr = validateEmailInput();
    if (!addr) return;
    const c = code.value.trim();
    if (!/^\d{6}$/.test(c)) { localError.value = '请输入 6 位邮箱验证码'; return; }
    if (!validateNewPassword()) return;
    emit('submit', { mode: 'reset', email: addr, code: c, newPassword: password.value });
    return;
  }

  // local-reset：桌面本地版本机直接重置密码
  const u = username.value.trim();
  if (!u) { localError.value = '请输入用户名'; return; }
  if (!validateNewPassword()) return;
  emit('submit', { mode: 'local-reset', username: u, newPassword: password.value });
}
</script>

<template>
  <div class="modal-mask" @mousedown.self="!busy && emit('close')">
    <div class="modal-card auth-card" role="dialog" aria-modal="true">
      <button type="button" class="icon-btn auth-close" title="关闭" :disabled="busy" @click="emit('close')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>

      <div class="auth-brand">
        <div class="brand-seal serif" aria-hidden="true"><span>漫</span><span>迹</span></div>
        <h2 class="serif">漫迹</h2>
        <p>
          <template v-if="tab === 'reset'">通过邮箱验证码找回密码</template>
          <template v-else-if="tab === 'local-reset'">重置本机账号密码</template>
          <template v-else>把走过的路，留在地图上</template>
        </p>
      </div>

      <div v-if="tab === 'login' || tab === 'register'" class="auth-tabs">
        <button type="button" :class="{ active: tab === 'login' }" @click="switchTab('login')">登录</button>
        <button v-if="emailEnabled || !demoEnabled" type="button" :class="{ active: tab === 'register' }" @click="switchTab('register')">注册</button>
      </div>
      <div v-else class="auth-reset-head">
        <button type="button" class="link-btn auth-back" :disabled="busy" @click="switchTab('login')">← 返回登录</button>
      </div>

      <form class="auth-form" @submit.prevent="submit">
        <!-- 登录 -->
        <template v-if="tab === 'login'">
          <label class="field">
            <span class="field-label">{{ demoEnabled ? '邮箱或体验账号' : emailEnabled ? '邮箱' : '用户名' }}</span>
            <input
              v-model="username"
              type="text"
              :maxlength="emailEnabled || demoEnabled ? 254 : 20"
              autocomplete="username"
              :placeholder="demoEnabled ? '请输入邮箱或 demo' : emailEnabled ? '请输入邮箱' : '请输入用户名'"
            />
          </label>
          <label class="field">
            <span class="field-label">密码</span>
            <input v-model="password" type="password" maxlength="72" autocomplete="current-password" placeholder="请输入密码" />
          </label>
          <div v-if="emailEnabled || !demoEnabled" class="auth-links">
            <button type="button" class="link-btn auth-forgot" :disabled="busy" @click="switchTab(emailEnabled ? 'reset' : 'local-reset')">忘记密码？</button>
          </div>
          <p v-if="!emailEnabled && !demoEnabled" class="auth-hint">本地版忘记密码可直接在本机重置，无需邮箱。</p>
        </template>

        <!-- 注册：网页版邮箱 + 验证码；本地版用户名 -->
        <template v-else-if="tab === 'register'">
          <template v-if="emailEnabled">
            <label class="field">
              <span class="field-label">邮箱</span>
              <input v-model="email" type="email" maxlength="254" autocomplete="email" placeholder="you@example.com" />
            </label>
            <label class="field">
              <span class="field-label">邮箱验证码</span>
              <div class="code-row">
                <input
                  v-model="code"
                  type="text"
                  inputmode="numeric"
                  maxlength="6"
                  autocomplete="one-time-code"
                  placeholder="6 位数字"
                />
                <button
                  type="button"
                  class="btn ghost code-btn"
                  :disabled="busy || codeBusy || codeCooldown > 0"
                  @click="sendCode('register')"
                >
                  {{ codeCooldown > 0 ? `${codeCooldown}s 后重发` : codeBusy ? '发送中…' : codeSent ? '重新发送' : '获取验证码' }}
                </button>
              </div>
            </label>
            <p v-if="codeMessage" class="auth-hint auth-code-hint" role="status">{{ codeMessage }}</p>
          </template>
          <template v-else>
            <label class="field">
              <span class="field-label">用户名</span>
              <input v-model="username" type="text" maxlength="20" autocomplete="username" placeholder="2–20 位中文、字母、数字或下划线" />
            </label>
          </template>
          <label class="field">
            <span class="field-label">密码</span>
            <input v-model="password" type="password" maxlength="72" autocomplete="new-password" placeholder="至少 6 位" />
          </label>
          <label class="field">
            <span class="field-label">确认密码</span>
            <input v-model="confirmPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="再输入一次密码" />
          </label>
          <p v-if="!emailEnabled" class="auth-hint">本地版账号只保存在这台电脑上，不需要邮箱验证；忘记密码可在登录页直接重置。</p>
        </template>

        <!-- 网页版：邮箱验证码重置密码 -->
        <template v-else-if="tab === 'reset'">
          <label class="field">
            <span class="field-label">注册邮箱</span>
            <input v-model="email" type="email" maxlength="254" autocomplete="email" placeholder="请输入注册邮箱" />
          </label>
          <label class="field">
            <span class="field-label">邮箱验证码</span>
            <div class="code-row">
              <input
                v-model="code"
                type="text"
                inputmode="numeric"
                maxlength="6"
                autocomplete="one-time-code"
                placeholder="6 位数字"
              />
              <button
                type="button"
                class="btn ghost code-btn"
                :disabled="busy || codeBusy || codeCooldown > 0"
                @click="sendCode('reset')"
              >
                {{ codeCooldown > 0 ? `${codeCooldown}s 后重发` : codeBusy ? '发送中…' : codeSent ? '重新发送' : '获取验证码' }}
              </button>
            </div>
          </label>
          <p v-if="codeMessage" class="auth-hint auth-code-hint" role="status">{{ codeMessage }}</p>
          <p v-else class="auth-hint">验证码会发送到注册邮箱，10 分钟内有效。</p>
          <label class="field">
            <span class="field-label">新密码</span>
            <input v-model="password" type="password" maxlength="72" autocomplete="new-password" placeholder="至少 6 位" />
          </label>
          <label class="field">
            <span class="field-label">确认新密码</span>
            <input v-model="confirmPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="再输入一次新密码" />
          </label>
        </template>

        <!-- 桌面本地版：直接重置本机账号密码 -->
        <template v-else>
          <label class="field">
            <span class="field-label">用户名</span>
            <input v-model="username" type="text" maxlength="20" autocomplete="username" placeholder="请输入要重置的用户名" />
          </label>
          <label class="field">
            <span class="field-label">新密码</span>
            <input v-model="password" type="password" maxlength="72" autocomplete="new-password" placeholder="至少 6 位" />
          </label>
          <label class="field">
            <span class="field-label">确认新密码</span>
            <input v-model="confirmPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="再输入一次新密码" />
          </label>
          <p class="auth-hint auth-local-warn">本地版账号数据保存在这台电脑上，无需邮箱验证。重置后旧密码立即失效，并使用新密码自动登录。</p>
        </template>

        <div v-if="localError || error" class="form-error">{{ localError || error }}</div>
        <button type="submit" class="btn primary auth-submit" :disabled="busy">
          {{ busy ? '请稍候…' : tab === 'login' ? '登录' : tab === 'register' ? '注册并开始记录' : '重置密码并登录' }}
        </button>
      </form>

      <div v-if="demoEnabled && tab === 'login'" class="demo-entry">
        <button type="button" class="link-btn" :disabled="busy" @click="emit('demo')">免注册体验 →</button>
        <span>账号和密码均为 <strong>demo</strong></span>
        <p class="demo-note">体验数据仅在当前页面可见，刷新或退出后清空。</p>
      </div>
      <p v-else class="auth-note">
        <template v-if="tab === 'reset'">重置成功后将自动登录，其他设备上的旧登录会失效。</template>
        <template v-else-if="tab === 'local-reset'">本地账号与网页版账号相互独立，重置只影响这台电脑上的账号。</template>
        <template v-else-if="!emailEnabled">本地版账号与数据只保存在这台电脑上，网页版账号需在网页端单独注册。</template>
        <template v-else-if="tab === 'register'">邮箱仅用于登录与找回密码；足迹与照片按账号隔离保存。</template>
        <template v-else>足迹与照片按账号隔离保存，只有登录后才能添加和修改。</template>
      </p>
    </div>
  </div>
</template>

<script setup>
import { onBeforeUnmount, ref, watch } from 'vue';
import { api } from '../api.js';

import EmailField from './EmailField.vue';
import { emailError as validateEmail } from '../../../server/src/account.js';

const props = defineProps({
  mode: { type: String, default: 'login' }, // 'login' | 'register' | 'reset'
  emailEnabled: { type: Boolean, default: false },
  demoEnabled: { type: Boolean, default: false },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' },
});
const emit = defineEmits(['close', 'submit', 'switch', 'demo']);

const tab = ref(props.mode);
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
  tab.value = m;
  resetForm();
});

watch(email, () => {
  code.value = '';
  codeSent.value = false;
  codeMessage.value = '';
  localError.value = '';
  clearCooldown();
});
onBeforeUnmount(clearCooldown);

function switchTab(t) {
  if (props.busy || codeBusy.value || tab.value === t) return;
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
  localError.value = validateEmail(addr, { newAddress: purpose === 'register' });
  if (localError.value) return;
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

function submit() {
  localError.value = '';
  if (props.busy || codeBusy.value) return;
  const addr = email.value.trim();
  const login = tab.value === 'login';
  // 正式密码至少 6 位，demo / demo 不会占用同名前缀的真实邮箱。
  const demo = login && props.demoEnabled && password.value === 'demo' && (addr === 'demo@qq.com' || addr === 'demo');
  if (!demo) {
    localError.value = validateEmail(addr, { newAddress: tab.value === 'register' });
    if (localError.value) return;
  }
  if (login) {
    if (!password.value) { localError.value = '请输入密码'; return; }
    emit('submit', { mode: 'login', identifier: demo ? 'demo' : addr, password: password.value });
    return;
  }
  const c = code.value.trim();
  if (!/^\d{6}$/.test(c)) { localError.value = '请输入 6 位邮箱验证码'; return; }
  if (password.value.length < 6) { localError.value = '密码至少需要 6 位'; return; }
  if (password.value !== confirmPassword.value) { localError.value = '两次输入的密码不一致'; return; }
  const credentials = tab.value === 'reset' ? { newPassword: password.value } : { password: password.value };
  emit('submit', { mode: tab.value, email: addr, code: c, ...credentials });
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
          <template v-else>把走过的路，留在地图上</template>
        </p>
      </div>

      <div v-if="tab === 'login' || tab === 'register'" class="auth-tabs">
        <button type="button" :class="{ active: tab === 'login' }" @click="switchTab('login')">登录</button>
        <button v-if="emailEnabled" type="button" :class="{ active: tab === 'register' }" @click="switchTab('register')">注册</button>
      </div>
      <div v-else class="auth-reset-head">
        <button type="button" class="link-btn auth-back" :disabled="busy" @click="switchTab('login')">← 返回登录</button>
      </div>

      <form class="auth-form" @submit.prevent="submit">
        <EmailField
          :key="tab" v-model="email" :login="tab === 'login'" :disabled="busy || codeBusy"
          :label="tab === 'reset' ? '注册邮箱' : '邮箱'"
        />
        <template v-if="tab !== 'login'">
          <label class="field">
            <span class="field-label">邮箱验证码</span>
            <div class="code-row">
              <input v-model="code" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="6 位数字" />
              <button type="button" class="btn ghost code-btn" :disabled="busy || codeBusy || codeCooldown > 0" @click="sendCode(tab)">
                {{ codeCooldown > 0 ? `${codeCooldown}s 后重发` : codeBusy ? '发送中…' : codeSent ? '重新发送' : '获取验证码' }}
              </button>
            </div>
          </label>
          <p v-if="codeMessage" class="auth-hint auth-code-hint" role="status">{{ codeMessage }}</p>
          <p v-else-if="tab === 'reset'" class="auth-hint">验证码会发送到注册邮箱，10 分钟内有效。</p>
        </template>
        <label class="field">
          <span class="field-label">{{ tab === 'reset' ? '新密码' : '密码' }}</span>
          <input v-model="password" type="password" maxlength="72" :autocomplete="tab === 'login' ? 'current-password' : 'new-password'" :placeholder="tab === 'login' ? '请输入密码' : '至少 6 位'" />
        </label>
        <label v-if="tab !== 'login'" class="field">
          <span class="field-label">{{ tab === 'reset' ? '确认新密码' : '确认密码' }}</span>
          <input v-model="confirmPassword" type="password" maxlength="72" autocomplete="new-password" placeholder="再输入一次密码" />
        </label>
        <div v-else-if="emailEnabled" class="auth-links">
          <button type="button" class="link-btn auth-forgot" :disabled="busy" @click="switchTab('reset')">忘记密码？</button>
        </div>

        <div v-if="localError || error" class="form-error">{{ localError || error }}</div>
        <button type="submit" class="btn primary auth-submit" :disabled="busy || codeBusy">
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
        <template v-else-if="tab === 'register'">邮箱仅用于登录与找回密码；足迹与照片按账号隔离保存。</template>
        <template v-else>足迹与照片按账号隔离保存，只有登录后才能添加和修改。</template>
      </p>
    </div>
  </div>
</template>

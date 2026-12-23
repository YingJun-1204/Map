<script setup>
import { computed, ref } from 'vue';

defineProps({
  label: { type: String, default: '邮箱' },
  login: Boolean,
  disabled: Boolean,
});
const address = defineModel({ type: String, required: true });
const domains = ['qq.com', '163.com', '126.com', 'gmail.com', 'outlook.com', 'hotmail.com',
  'foxmail.com', 'icloud.com', 'yeah.net', 'sina.com', 'aliyun.com', '139.com', '189.cn'];
const domain = ref(domains[0]);
const prefix = computed(() => address.value.split('@', 1)[0]);

// 输入完整邮箱或使用浏览器自动填充时，识别常用后缀，其他地址完整保留。
function update(event) {
  const input = event.target;
  const text = input.value.trim();
  // 自定义地址逐字输入时，不能提前截断以常用域名开头的长后缀。
  if (text.includes('@') && (domain.value || event.inputType !== 'insertText')) {
    const parts = text.split('@');
    const suffix = parts[1].toLowerCase();
    domain.value = parts.length === 2 && domains.includes(suffix) ? suffix : '';
  }
  const shown = domain.value ? text.split('@', 1)[0] : text;
  if (input.value !== shown) input.value = shown;
  address.value = shown && domain.value ? shown + '@' + domain.value : shown;
}

function selectDomain(suffix) {
  domain.value = suffix;
  address.value = prefix.value ? prefix.value + '@' + suffix : '';
}
</script>

<template>
  <div class="field">
    <span class="field-label">{{ label }}</span>
    <div class="email-row">
      <input
        class="email-input" type="text" inputmode="email" autocapitalize="none" spellcheck="false"
        :aria-label="domain ? '邮箱前缀' : '完整邮箱地址'" :disabled="disabled"
        :autocomplete="login ? 'username' : 'email'" :value="domain ? prefix : address"
        :placeholder="domain ? (login ? '邮箱前缀或 demo' : '邮箱前缀') : '完整邮箱地址'"
        @input="update"
      />
      <select aria-label="邮箱后缀" :value="domain" :disabled="disabled" @change="selectDomain($event.target.value)">
        <option v-for="d in domains" :key="d" :value="d">@{{ d }}</option>
        <option value="">自定义</option>
      </select>
    </div>
  </div>
</template>

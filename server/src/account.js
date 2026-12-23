// 浏览器和服务端共用的纯校验逻辑。不要在这里引入 Node 依赖或服务端配置。
/** 基础格式校验（不追求 RFC 全集，够用且不误伤常见邮箱） */
function isValidEmail(email) {
  if (!email || email.length > 254) return false;
  return /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(email);
}

// 老账号仍可登录和找回密码，只有注册和换绑限制新邮箱的前缀长度。
export function emailError(address, { newAddress = false } = {}) {
  if (!address) return '请输入邮箱';
  if (address.length > 254) return '完整邮箱地址不能超过 254 位';
  if (!isValidEmail(address)) return '请输入正确的邮箱地址';
  if (newAddress && address.indexOf('@') > 64) return '邮箱前缀不能超过 64 位，后缀不计入';
  return '';
}

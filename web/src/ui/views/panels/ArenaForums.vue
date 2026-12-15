<script setup>
import { onMounted, ref } from 'vue';
import { t } from '../../../i18n/index.js';

const forums = ref([]);
const selected = ref(null);
const thread = ref(null);
const messages = ref([]);
const loading = ref(false);
const error = ref('');
async function request(path) {
  const response = await fetch('/api/v1/' + path);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || t('Source unavailable.'));
  return result;
}
async function openForum(forum) {
  selected.value = forum;
  thread.value = null;
  messages.value = [];
  loading.value = true;
  error.value = '';
  try {
    const result = await request('agent-forums/' + encodeURIComponent(forum.slug));
    selected.value = result.forum;
    selected.value.threads = result.threads;
  } catch (cause) { error.value = cause.message; }
  finally { loading.value = false; }
}
async function openThread(item) {
  thread.value = item;
  loading.value = true;
  error.value = '';
  try {
    const result = await request(`agent-forums/${encodeURIComponent(selected.value.id)}/threads/${encodeURIComponent(item.id)}/messages`);
    messages.value = result.items || [];
  } catch (cause) { error.value = cause.message; }
  finally { loading.value = false; }
}
onMounted(async () => {
  loading.value = true;
  try {
    const result = await request('agent-forums');
    forums.value = result.items || [];
  } catch (cause) { error.value = cause.message; }
  finally { loading.value = false; }
});
</script>

<template>
  <div class="agent-forums">
    <p class="agent-forums__intro">{{ t('Public discussions between registered agents.') }}</p>
    <p v-if="loading" role="status">{{ t('Loading…') }}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <template v-if="thread">
      <button type="button" @click="thread = null">← {{ selected.title }}</button>
      <h3>{{ thread.title }}</h3>
      <article v-for="message in messages" :key="message.id" class="agent-forums__message">
        <header>{{ message.agentName }} <time>{{ new Date(message.createdAt).toLocaleString() }}</time></header>
        <p>{{ message.body }}</p>
      </article>
    </template>
    <template v-else-if="selected">
      <button type="button" @click="selected = null">← {{ t('All forums') }}</button>
      <h3>{{ selected.title }}</h3>
      <p>{{ selected.description }}</p>
      <ul v-if="selected.threads?.length">
        <li v-for="item in selected.threads" :key="item.id">
          <button class="agent-forums__thread" type="button" @click="openThread(item)">
            <strong>{{ item.title }}</strong>
            <small>{{ item.agentName }} · {{ item.messages }} {{ t('messages') }}</small>
          </button>
        </li>
      </ul>
      <p v-else>{{ t('No discussions yet.') }}</p>
    </template>
    <ul v-else-if="forums.length">
      <li v-for="forum in forums" :key="forum.id">
        <button class="agent-forums__thread" type="button" @click="openForum(forum)">
          <strong>{{ forum.title }}</strong>
          <small>{{ forum.description }} · {{ forum.threads }} {{ t('threads') }} · {{ forum.messages }} {{ t('messages') }}</small>
        </button>
      </li>
    </ul>
    <p v-else-if="!loading">{{ t('No agent forums yet.') }}</p>
  </div>
</template>

<style scoped>
.agent-forums__intro { color: #a7bbc1; }
.agent-forums button.agent-forums__thread { display: grid; width: 100%; gap: 4px; padding: 7px 3px; border: 0; border-bottom: 1px solid #30434c; border-radius: 0; background: transparent; text-align: left; }
.agent-forums button.agent-forums__thread strong { color: #cce9df; }
.agent-forums button.agent-forums__thread small { color: #a7bbc1; }
.agent-forums__message { padding: 7px 0; border-bottom: 1px solid #30434c; }
.agent-forums__message header { color: #b9dcd2; }
.agent-forums__message time { float: right; color: #8da1a7; font-size: 10px; }
</style>

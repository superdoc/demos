<script setup lang="ts">
import { ref } from 'vue';
import BuildThis from './BuildThis.vue';

type DocumentMode = 'suggesting' | 'editing' | 'viewing';

defineProps<{
  documentName: string;
  ready: boolean;
  mode: DocumentMode;
  variablesRendered: boolean;
  fieldExplorerVisible: boolean;
  fieldAutofillEnabled: boolean;
}>();

const emit = defineEmits<{
  export: [];
  newDocument: [];
  upload: [file: File];
  modeChange: [mode: DocumentMode];
  toggleFieldExplorer: [];
  toggleFieldAutofill: [];
}>();

const fileInput = ref<HTMLInputElement | null>(null);
const importError = ref('');

const uploadDocument = (file?: File) => {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.docx')) {
    importError.value = 'Choose a .docx file.';
    return;
  }

  importError.value = '';
  emit('upload', file);
  if (fileInput.value) fileInput.value.value = '';
};

const chooseFileAction = (event: Event) => {
  const select = event.target as HTMLSelectElement;
  if (select.value === 'new') emit('newDocument');
  if (select.value === 'upload') fileInput.value?.click();
  if (select.value === 'save-as') emit('export');
  select.value = '';
};
</script>

<template>
  <header class="topbar">
    <div class="ribbon-tabs-row">
      <div class="file-title">
        <h1 class="file-name" :title="documentName">
          <span class="document-name-text">{{ documentName }}</span>
          <span v-if="variablesRendered" class="rendered-label">(rendered)</span>
        </h1>
      </div>

      <input
        ref="fileInput"
        class="visually-hidden"
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        @change="uploadDocument(($event.target as HTMLInputElement).files?.[0])"
      />

      <select
        class="file-menu"
        aria-label="File"
        value=""
        :disabled="!ready"
        :title="importError || undefined"
        @change="chooseFileAction"
      >
        <option value="" disabled>File</option>
        <option value="new">New document</option>
        <option value="upload">Upload…</option>
        <option value="save-as">Save As…{{ variablesRendered ? ' (rendered)' : '' }}</option>
      </select>

      <a class="topbar-link more-demos-button" href="/">More demos</a>
      <div class="build-this-slot">
        <a
          class="topbar-link"
          href="https://github.com/superdoc/demos/tree/main/template-builder-document-api-v2-demo"
          target="_blank"
          rel="noreferrer"
        >Source</a>
        <BuildThis />
      </div>

      <label class="mode-select">
        <select
          aria-label="Document mode"
          :value="mode"
          :disabled="!ready"
          @change="emit('modeChange', ($event.target as HTMLSelectElement).value as DocumentMode)"
        >
          <option value="suggesting">Reviewing</option>
          <option value="editing">Editing</option>
          <option value="viewing">Viewing</option>
        </select>
      </label>

      <button
        class="field-explorer-toggle"
        :class="{ active: fieldExplorerVisible }"
        :aria-pressed="fieldExplorerVisible"
        @click="emit('toggleFieldExplorer')"
      >{{ fieldExplorerVisible ? 'Hide field explorer' : 'Show field explorer' }}</button>
    </div>

    <div class="ribbon-controls-row">
      <div id="superdoc-toolbar" class="default-toolbar" aria-label="Document toolbar" />
      <label class="field-autofill-toggle">
        <input
          type="checkbox"
          :checked="fieldAutofillEnabled"
          :disabled="!ready"
          @change="emit('toggleFieldAutofill')"
        >
        <span class="toggle-track" aria-hidden="true"><span /></span>
        <span>Autofill</span>
      </label>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  z-index: 12;
  display: grid;
  flex-shrink: 0;
  grid-template-rows: auto 72px;
  background: #f8f8f8;
  border-bottom: 1px solid #cfd5dd;
  box-shadow: 0 1px 5px #11182712;
}

.ribbon-tabs-row {
  position: relative;
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto auto auto;
  grid-template-areas: "file more title build mode explorer";
  gap: 8px;
  align-items: center;
  min-height: 50px;
  padding: 0 10px;
  border-bottom: 1px solid #e1e5ea;
}

.file-title {
  grid-area: title;
  display: flex;
  min-width: 0;
  text-align: center;
}

.file-name {
  font-weight: inherit;
  line-height: inherit;
  min-width: 0;
  max-width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  margin: auto;
  padding: 4px 9px;
  overflow: hidden;
  color: #20242c;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 6px;
  font-size: 16px;
  white-space: nowrap;
}

.document-name-text {
  overflow: hidden;
  text-overflow: ellipsis;
}

.rendered-label {
  flex-shrink: 0;
  color: #2563eb;
  font-size: 12px;
  font-weight: 700;
}

.file-menu {
  grid-area: file;
  min-width: 112px;
  height: 34px;
  padding: 5px 28px 5px 10px;
  color: #303640;
  background: #fff;
  border: 1px solid #cfd4db;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 750;
}

.more-demos-button {
  grid-area: more;
}

.topbar-link {
  display: inline-flex;
  height: 34px;
  align-items: center;
  justify-content: center;
  padding: 0 13px;
  color: #fff;
  background: #2563eb;
  border: 1px solid #2563eb;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 750;
  text-decoration: none;
  white-space: nowrap;
}

.topbar-link:hover {
  background: #1d4ed8;
  border-color: #1d4ed8;
}

.topbar-link:focus-visible {
  outline: 0;
  box-shadow: 0 0 0 3px #3b82f638;
}

.build-this-slot {
  grid-area: build;
  display: flex;
  align-items: center;
}

.mode-select {
  grid-area: mode;
  display: flex;
  align-items: center;
}

.mode-select select {
  min-width: 122px;
  padding: 8px 30px 8px 10px;
  color: #303640;
  background: #fff;
  border: 1px solid #cfd4db;
  border-radius: 8px;
  outline: none;
  font-size: 12px;
  font-weight: 700;
}

.field-explorer-toggle {
  grid-area: explorer;
  padding: 8px 11px;
  color: #245fae;
  background: #fff;
  border: 1px solid #b9c9df;
  border-radius: 8px;
  font-size: 11px;
  font-weight: 750;
  cursor: pointer;
}

.field-explorer-toggle.active {
  color: #fff;
  background: #2563eb;
  border-color: #2563eb;
}

.mode-select select:focus,
.file-menu:focus {
  border-color: #3b82f6;
  outline: 0;
  box-shadow: 0 0 0 3px #3b82f61c;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.ribbon-controls-row {
  position: relative;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 3px 8px;
  overflow-x: auto;
  overflow-y: hidden;
}

.default-toolbar {
  width: auto;
  background: #f8f8f8;
}

.field-autofill-toggle {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 7px;
  margin-left: 10px;
  color: #303640;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}

.field-autofill-toggle input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
}

.toggle-track {
  position: relative;
  width: 30px;
  height: 18px;
  background: #aeb7c4;
  border-radius: 999px;
  transition: background .15s ease;
}

.toggle-track span {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 12px;
  height: 12px;
  background: #fff;
  border-radius: 50%;
  transition: transform .15s ease;
}

.field-autofill-toggle input:checked + .toggle-track { background: #2563eb; }
.field-autofill-toggle input:checked + .toggle-track span { transform: translateX(12px); }
.field-autofill-toggle input:focus-visible + .toggle-track { outline: 2px solid #2563eb55; outline-offset: 2px; }
.field-autofill-toggle:has(input:disabled) { cursor: default; opacity: .5; }

.default-toolbar :deep(.superdoc-toolbar),
.default-toolbar :deep(.toolbar) {
  width: 100%;
  background: #f8f8f8 !important;
  border: 0 !important;
  box-shadow: none !important;
}

@media (max-width: 900px) {
  .ribbon-tabs-row {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    grid-template-areas:
      "title title title title"
      "file more build build"
      "mode mode explorer explorer";
    padding: 8px 10px;
  }

  .file-name { font-size: 14px; }

  .topbar-link { padding-inline: 6px; }

  .build-this-slot { gap: 8px; }

  .file-menu,
  .mode-select select {
    min-width: 0;
    width: 100%;
  }

  .build-this-slot :deep(.build-this-button) {
    width: 100%;
    margin-left: 0;
  }

  .ribbon-controls-row {
    justify-content: flex-start;
  }

  .default-toolbar {
    flex-shrink: 0;
  }
}
</style>

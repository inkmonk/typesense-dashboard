<template>
  <q-page padding>
    <q-banner v-if="state.error" class="text-white bg-red q-mb-md">{{ state.error }}</q-banner>
    <q-table
      flat
      bordered
      :rows="state.people"
      :columns="columns"
      row-key="id"
      :loading="state.loading"
      :filter="state.filter"
      :pagination="{ rowsPerPage: 50, sortBy: 'full_name' }"
      no-data-label="Nobody yet. People appear here after they sign in once."
    >
      <template #top-left>
        <div>
          <div class="text-h6"><q-icon size="md" name="sym_s_manage_accounts" /> Managers</div>
          <div class="text-caption">
            Ops people without the PIA Admin tick. Managers can edit documents, synonyms and
            curations.
          </div>
        </div>
      </template>
      <template #top-right>
        <q-input v-model="state.filter" borderless dense debounce="300" placeholder="Search">
          <template #append>
            <q-icon name="sym_s_search" />
          </template>
        </q-input>
      </template>
      <template #body-cell-manager="props">
        <q-td :props="props">
          <q-toggle
            :model-value="props.row.manager"
            :disable="state.loading"
            :aria-label="`Manager: ${props.row.full_name}`"
            @update:model-value="(value: boolean) => toggle(props.row.id, value)"
          />
        </q-td>
      </template>
    </q-table>
  </q-page>
</template>

<script setup lang="ts">
import type { QTableProps } from 'quasar';
import { onMounted, reactive } from 'vue';

import { listPeople, setManager } from '@/shared/gateway';
import type { Person } from '@/shared/gateway';
import { useNodeStore } from '@/stores/node';

const store = useNodeStore();

const columns: QTableProps['columns'] = [
  { name: 'full_name', label: 'Name', field: 'full_name', align: 'left', sortable: true },
  { name: 'employee_id', label: 'Employee ID', field: 'employee_id', align: 'left' },
  { name: 'manager', label: 'Manager', field: 'manager', align: 'center', sortable: true },
  { name: 'updated_by', label: 'Last changed by', field: 'updated_by', align: 'left' },
];

const state = reactive({
  people: [] as Person[],
  loading: false,
  error: '',
  filter: '',
});

async function load(request: (access: string) => Promise<Person[]>) {
  const access = store.piaSession?.access;
  if (!access) return;
  state.loading = true;
  state.error = '';
  try {
    state.people = await request(access);
  } catch (error) {
    state.error = (error as Error).message;
  } finally {
    state.loading = false;
  }
}

function toggle(id: number, manager: boolean) {
  void load((access) => setManager(access, id, manager));
}

onMounted(() => {
  void load(listPeople);
});
</script>

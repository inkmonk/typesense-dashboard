import axios from 'axios';
import type { AxiosResponse } from 'axios';

/** What the gateway lets a PIA user do. It alone decides; the dashboard only mirrors it. */
export type Role = 'admin' | 'manager' | 'readonly';

export interface Person {
  id: number;
  full_name: string;
  employee_id: string;
  manager: boolean;
  updated_by?: string;
  updated_at?: string;
}

// /gateway/ sits next to /v1 on the same host (see gateway/nginx)
const client = axios.create({
  baseURL: new URL('gateway/', import.meta.env.TYPESENSE_API_URL).toString(),
  validateStatus: () => true,
});

const bearer = (access: string) => ({ headers: { Authorization: `Bearer ${access}` } });

function people(response: AxiosResponse): Person[] {
  if (response.status !== 200) {
    throw new Error(response.data?.error || `Request failed (${response.status})`);
  }
  return response.data.people;
}

/** 'expired' when PIA rejects the token, 'denied' without the ops tick. Throws otherwise. */
export async function gatewayMe(
  access: string,
): Promise<{ role: Role; fullName: string } | 'expired' | 'denied'> {
  const response = await client.get('me', bearer(access));
  if (response.status === 401) return 'expired';
  if (response.status === 403) return 'denied';
  if (response.status !== 200 || !response.data?.role) {
    throw new Error(`Role check failed (${response.status})`);
  }
  return { role: response.data.role, fullName: response.data.full_name || '' };
}

export async function listPeople(access: string): Promise<Person[]> {
  return people(await client.get('managers', bearer(access)));
}

export async function setManager(access: string, id: number, manager: boolean): Promise<Person[]> {
  return people(await client.put(`managers/${id}`, { manager }, bearer(access)));
}

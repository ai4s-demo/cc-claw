export type ToolTemplateType = 'rest-api' | 'database' | 'shell-script';

export interface ToolTemplate {
  name: string;
  type: ToolTemplateType;
  config: RestApiToolConfig | DatabaseToolConfig | ShellScriptToolConfig;
}

export interface RestApiToolConfig {
  baseUrl: string;
  auth: {
    type: 'none' | 'bearer' | 'api-key';
    token?: string;
    headerName?: string;
  };
  endpoints: RestApiEndpoint[];
}

export interface RestApiEndpoint {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  path: string;
  params?: string[];
  description: string;
}

export interface DatabaseToolConfig {
  engine: 'postgres' | 'mysql' | 'dynamodb';
  connectionString: string;
  queries: DatabaseQuery[];
}

export interface DatabaseQuery {
  name: string;
  sql: string;
  params?: string[];
  description: string;
}

export interface ShellScriptToolConfig {
  scripts: ShellScript[];
}

export interface ShellScript {
  name: string;
  command: string;
  args?: string[];
  description: string;
  timeout?: number;
}

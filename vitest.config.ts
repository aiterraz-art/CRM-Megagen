import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    // Algunas utilidades importan el cliente de Supabase, que exige URL y llave al crearse.
    // Los tests no hacen llamadas de red: estos valores solo permiten importar los modulos.
    env: {
      VITE_SUPABASE_URL: 'http://localhost:54321',
      VITE_SUPABASE_ANON_KEY: 'test-anon-key',
    },
  },
})

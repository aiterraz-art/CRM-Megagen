#!/usr/bin/env node
/**
 * Registro y aplicacion de migraciones en las bases de produccion.
 *
 * Cada base guarda en crm_migrations.applied que archivos de supabase/migrations se
 * aplicaron (nombre completo, firma sha256, fecha, quien y como). Asi se puede saber que
 * falta en cada base en vez de confiar en la memoria.
 *
 * Uso:
 *   npm run db:migrate -- status                     Muestra lo pendiente en cada base.
 *   npm run db:migrate -- apply [--target X] [--yes] Prueba y aplica lo pendiente, en orden.
 *   npm run db:migrate -- apply --dry-run             Solo prueba lo pendiente; no cambia nada.
 *   npm run db:migrate -- apply --until a.sql         Aplica lo pendiente hasta ese archivo inclusive
 *        (para dejar en espera una migracion que va despues de publicar la app).
 *   npm run db:migrate -- baseline --except a.sql,b.sql [--target X] [--yes]
 *        Solo una vez: registra como ya aplicadas todas las migraciones existentes menos las
 *        indicadas, sin ejecutarlas (para empezar el registro en una base existente).
 *
 * Cada migracion se prueba primero dentro de una transaccion que se deshace; si pasa, se
 * aplica en una sola transaccion junto con su registro, de modo que nunca queda a medias
 * ni aplicada sin registrar. Un candado evita que dos personas apliquen a la vez.
 *
 * La conexion usa SSH (llave de quien ejecuta) y psql dentro del contenedor de la base;
 * la clave de Postgres nunca sale del servidor.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'supabase', 'migrations');
const CONFIG = JSON.parse(readFileSync(join(ROOT, 'supabase', 'migration-targets.json'), 'utf8'));
const FILE_NAME_PATTERN = /^\d{14}_[a-z0-9_]+\.sql$/;
const LOCK_KEY = 74125; // candado de asesoria compartido por todas las ejecuciones

const TRACKING_DDL = `
CREATE SCHEMA IF NOT EXISTS crm_migrations;
REVOKE ALL ON SCHEMA crm_migrations FROM PUBLIC;
CREATE TABLE IF NOT EXISTS crm_migrations.applied (
    file_name text PRIMARY KEY,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    applied_by text NOT NULL,
    mode text NOT NULL CHECK (mode IN ('applied', 'baseline'))
);
REVOKE ALL ON crm_migrations.applied FROM PUBLIC;
`;

// ---------------------------------------------------------------------------- utilidades

const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
    const index = args.indexOf(`--${name}`);
    return index >= 0 ? args[index + 1] : undefined;
};

const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const localFiles = () => readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => {
        if (!FILE_NAME_PATTERN.test(name)) throw new Error(`Nombre de migracion no valido: ${name}`);
        const content = readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
        return { name, content, checksum: sha256(content) };
    });

const actor = () => {
    const git = spawnSync('git', ['config', 'user.name'], { encoding: 'utf8' });
    return (git.stdout || '').trim() || process.env.USER || 'desconocido';
};

/** Ejecuta SQL en una base. Devuelve la salida (filas separadas por saltos, columnas por |). */
const runSql = (target, sql, { singleTransaction = false } = {}) => {
    const psql = `PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U supabase_admin -d postgres -At -X -q -v ON_ERROR_STOP=1${singleTransaction ? ' --single-transaction' : ''}`;
    const remote = `docker exec -i ${target.container} sh -c '${psql}'`;
    const result = spawnSync('ssh', ['-o', 'BatchMode=yes', CONFIG.sshHost, remote], {
        input: sql,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
        const message = (result.stderr || result.stdout || '').trim();
        throw new Error(message || `psql termino con codigo ${result.status}`);
    }
    return result.stdout.trim();
};

const selectTargets = () => {
    const wanted = option('target');
    const targets = wanted ? CONFIG.targets.filter((target) => target.name === wanted) : CONFIG.targets;
    if (targets.length === 0) throw new Error(`No existe la base "${wanted}". Opciones: ${CONFIG.targets.map((t) => t.name).join(', ')}`);
    return targets;
};

const confirm = async (question) => {
    if (flag('yes')) return true;
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`${question} (escribe "si" para continuar): `);
    rl.close();
    return answer.trim().toLowerCase() === 'si';
};

const ensureTracking = (target) => runSql(target, TRACKING_DDL, { singleTransaction: true });

const readApplied = (target) => {
    const output = runSql(target, `SELECT file_name || '|' || checksum || '|' || mode FROM crm_migrations.applied ORDER BY file_name;`);
    const applied = new Map();
    output.split('\n').filter(Boolean).forEach((line) => {
        const [fileName, checksum, mode] = line.split('|');
        applied.set(fileName, { checksum, mode });
    });
    return applied;
};

/** Lo que falta aplicar en una base, y las migraciones ya aplicadas que cambiaron despues. */
const planFor = (target, files, applied) => {
    const skip = new Set(target.skip || []);
    const pending = files.filter((file) => !applied.has(file.name) && !skip.has(file.name));
    const changed = files.filter((file) => applied.has(file.name) && applied.get(file.name).checksum !== file.checksum);
    const unknown = [...applied.keys()].filter((name) => !files.some((file) => file.name === name));
    return { pending, changed, unknown };
};

/** Una migracion con BEGIN/COMMIT propios no puede ir dentro de la transaccion del comando. */
const hasOwnTransaction = (content) => /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/im.test(content)
    || /\bCONCURRENTLY\b/i.test(content);

// ------------------------------------------------------------------------------ comandos

const status = () => {
    const files = localFiles();
    let pendingTotal = 0;
    for (const target of selectTargets()) {
        ensureTracking(target);
        const { pending, changed, unknown } = planFor(target, files, readApplied(target));
        pendingTotal += pending.length;
        console.log(`\n${target.name}: ${pending.length === 0 ? 'al dia' : `${pending.length} pendiente(s)`}`);
        pending.forEach((file) => console.log(`  pendiente  ${file.name}`));
        changed.forEach((file) => console.log(`  MODIFICADA ${file.name}  (cambio despues de aplicarse: revisala; no se vuelve a aplicar sola)`));
        unknown.forEach((name) => console.log(`  sin archivo ${name}  (registrada en la base pero no existe en el repositorio)`));
        (target.skip || []).forEach((name) => console.log(`  omitida    ${name}  (no corresponde a esta base)`));
    }
    return pendingTotal;
};

const apply = async () => {
    const files = localFiles();
    const by = actor();
    const until = option('until');
    if (flag('until') && !files.some((file) => file.name === until)) throw new Error(`--until: no existe ${until || '(falta el archivo)'}`);
    for (const target of selectTargets()) {
        ensureTracking(target);
        const pending = planFor(target, files, readApplied(target)).pending.filter((file) => !until || file.name <= until);
        if (pending.length === 0) {
            console.log(`\n${target.name}: al dia`);
            continue;
        }
        console.log(`\n${target.name}: ${pending.length} pendiente(s)`);
        pending.forEach((file) => console.log(`  ${file.name}`));
        const dryRun = flag('dry-run');
        if (!dryRun && !(await confirm(`Aplicar en ${target.name}?`))) {
            console.log('  Cancelado.');
            continue;
        }

        for (const file of pending) {
            if (hasOwnTransaction(file.content)) {
                throw new Error(`${file.name} maneja su propia transaccion (BEGIN/COMMIT o CONCURRENTLY). Aplicala a mano y registrala con baseline.`);
            }
            const record = `INSERT INTO crm_migrations.applied (file_name, checksum, applied_by, mode) VALUES (${sqlLiteral(file.name)}, ${sqlLiteral(file.checksum)}, ${sqlLiteral(by)}, 'applied');`;
            const lock = `SELECT pg_advisory_xact_lock(${LOCK_KEY});`;

            process.stdout.write(`  ${file.name}: prueba... `);
            runSql(target, `BEGIN;\n${lock}\n${file.content}\n;\n${record}\nROLLBACK;\n`);
            if (dryRun) {
                console.log('ok (prueba sin cambios)');
                continue;
            }
            process.stdout.write('ok, aplicando... ');
            runSql(target, `${lock}\n${file.content}\n;\n${record}\n`, { singleTransaction: true });
            console.log('listo');
        }
    }
};

const baseline = async () => {
    const except = new Set((option('except') || '').split(',').map((name) => name.trim()).filter(Boolean));
    const files = localFiles();
    except.forEach((name) => {
        if (!files.some((file) => file.name === name)) throw new Error(`--except: no existe ${name}`);
    });
    const by = `${actor()} (registro inicial)`;
    for (const target of selectTargets()) {
        ensureTracking(target);
        const skip = new Set(target.skip || []);
        const applied = readApplied(target);
        const toRecord = files.filter((file) => !except.has(file.name) && !skip.has(file.name) && !applied.has(file.name));
        console.log(`\n${target.name}: se registraran ${toRecord.length} migracion(es) como ya aplicadas, sin ejecutarlas.`);
        if (except.size > 0) console.log(`  Quedan pendientes: ${[...except].join(', ')}`);
        if (toRecord.length === 0) continue;
        if (!(await confirm(`Registrar en ${target.name}?`))) {
            console.log('  Cancelado.');
            continue;
        }
        const values = toRecord
            .map((file) => `(${sqlLiteral(file.name)}, ${sqlLiteral(file.checksum)}, ${sqlLiteral(by)}, 'baseline')`)
            .join(',\n');
        runSql(target, `INSERT INTO crm_migrations.applied (file_name, checksum, applied_by, mode) VALUES\n${values}\nON CONFLICT (file_name) DO NOTHING;`, { singleTransaction: true });
        console.log('  Listo.');
    }
};

const main = async () => {
    try {
        if (command === 'status') {
            const pending = status();
            process.exitCode = pending > 0 ? 1 : 0;
        } else if (command === 'apply') {
            await apply();
        } else if (command === 'baseline') {
            await baseline();
        } else {
            console.log('Uso: npm run db:migrate -- status | apply [--target X] [--until a.sql] [--yes] [--dry-run] | baseline --except a.sql,b.sql [--target X] [--yes]');
            process.exitCode = 2;
        }
    } catch (error) {
        console.error(`\nError: ${error.message}`);
        process.exitCode = 1;
    }
};

await main();

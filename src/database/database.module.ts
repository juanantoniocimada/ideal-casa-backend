import { Global, Module } from '@nestjs/common';
import Database from 'better-sqlite3';
import mysql from 'mysql2/promise';
import path from 'node:path';
import { DbAdapter, MysqlDb, SqliteDb } from './db.adapter';

export const DB = Symbol('DB');
/** Compatibilidad con el token anterior. */
export const SQLITE = DB;

@Global()
@Module({
  providers: [
    {
      provide: DB,
      useFactory: (): DbAdapter => {
        const { DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME } = process.env;
        if (DB_HOST && DB_USER && DB_PASSWORD && DB_NAME) {
          const pool = mysql.createPool({
            host: DB_HOST,
            port: DB_PORT ? Number(DB_PORT) : 3306,
            user: DB_USER,
            password: DB_PASSWORD,
            database: DB_NAME,
            namedPlaceholders: true,
            // MySQL 8 (Dokploy) usa caching_sha2_password: sin TLS hay que
            // permitir recuperar la clave pública RSA en el primer login
            // (la conexión va por la red interna dokploy-network).
            allowPublicKeyRetrieval: true,
            connectionLimit: 10,
            decimalNumbers: true,
          });
          return new MysqlDb(pool);
        }
        const file = process.env.DATABASE_PATH
          ? path.resolve(process.env.DATABASE_PATH)
          : path.resolve(process.cwd(), '../ideal-casa-database/data/ideal-casa.sqlite');
        const database = new Database(file, { fileMustExist: true });
        database.pragma('foreign_keys = ON');
        database.pragma('busy_timeout = 5000');
        return new SqliteDb(database);
      },
    },
  ],
  exports: [DB],
})
export class DatabaseModule {}

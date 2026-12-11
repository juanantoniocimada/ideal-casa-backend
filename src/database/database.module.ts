import { Global, Module } from '@nestjs/common';
import Database from 'better-sqlite3';
import path from 'node:path';

export const SQLITE = Symbol('SQLITE');

@Global()
@Module({
  providers: [
    {
      provide: SQLITE,
      useFactory: () => {
        const file = process.env.DATABASE_PATH
          ? path.resolve(process.env.DATABASE_PATH)
          : path.resolve(process.cwd(), '../ideal-casa-database/data/ideal-casa.sqlite');
        const database = new Database(file, { fileMustExist: true });
        database.pragma('foreign_keys = ON');
        database.pragma('busy_timeout = 5000');
        return database;
      },
    },
  ],
  exports: [SQLITE],
})
export class DatabaseModule {}

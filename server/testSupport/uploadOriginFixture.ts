import type express from 'express';
import supertest from 'supertest';

/** Supertest does not send browser Origin automatically; model actual app fetch. */
export function browserUploadRequest(app: express.Express) {
  return supertest.agent(app).set('Origin', 'https://www.ologywood.com');
}

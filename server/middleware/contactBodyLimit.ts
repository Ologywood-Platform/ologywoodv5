import express, { type RequestHandler } from 'express';

export const CONTACT_BODY_LIMIT_BYTES = 64 * 1024;
const json = express.json({ limit: CONTACT_BODY_LIMIT_BYTES });
const form = express.urlencoded({ limit: CONTACT_BODY_LIMIT_BYTES, extended: false, parameterLimit: 32 });

/** Mounted at /api/trpc before the upload-sized global parsers. */
export const contactBodyLimit: RequestHandler = (req, res, next) => {
  let procedurePath: string;
  try { procedurePath = decodeURIComponent(req.path).replace(/^\//, ''); }
  catch { return next(); }
  if (!procedurePath.split(',').includes('contact.submit')) return next();

  const finish = (error?: any) => {
    if (!error) return next();
    const tooLarge = error.type === 'entity.too.large' || error.type === 'parameters.too.many';
    const status = tooLarge ? 413 : 400;
    const message = tooLarge ? 'Contact submission is too large.' : 'Invalid contact submission body.';
    // Never log parser errors: they can contain the submitted body.
    return res.status(status).json({ error: { json: {
      message,
      code: tooLarge ? -32013 : -32700,
      data: { code: tooLarge ? 'PAYLOAD_TOO_LARGE' : 'PARSE_ERROR', httpStatus: status },
    } } });
  };
  json(req, res, error => {
    if (error) return finish(error);
    form(req, res, finish);
  });
};

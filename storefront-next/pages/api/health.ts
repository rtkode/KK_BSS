import type { NextApiRequest, NextApiResponse } from "next";

/** The API checks this before telling admins the Next.js server is ready. */
export default function health(_req: NextApiRequest, res: NextApiResponse) {
  res.status(200).json({ ok: true });
}

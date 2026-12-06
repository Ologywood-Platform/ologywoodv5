export type PublicSeoHead = {
  title: string;
  description: string;
  keywords?: string;
  path?: string;
  image?: string;
  imageAlt?: string;
  type?: string;
  noindex?: boolean;
  productPriceAmount?: string;
  productPriceCurrency?: string;
  jsonLd?: object | object[];
};

/** Only viewer-independent display data may cross this boundary. */
export type PublicQuerySeed = { procedure: string[]; input?: unknown; data: unknown };
export type PublicSeoResolution = {
  status: 200 | 404 | 503;
  head: PublicSeoHead;
  seeds: PublicQuerySeed[];
  render: boolean;
};

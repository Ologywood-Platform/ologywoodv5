import { trpc } from '@/lib/trpc';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { BookOpen, Download, Eye, ImageIcon, ShoppingBag } from 'lucide-react';
import { merchUrl } from '@/lib/slugify';
import { Link } from 'wouter';

function formatExpectedDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)));
}

interface MerchDisplayProps {
  userId: number;
  userType: 'artist' | 'venue' | 'athlete';
  talentType?: string;
}

export function MerchDisplay({ userId, userType, talentType }: MerchDisplayProps) {
  const queryUserType = userType === 'athlete' ? 'artist' : userType;
  const { data: items, isLoading } = trpc.merch.getPublicItems.useQuery(
    { userId, userType: queryUserType as 'artist' | 'venue' },
    { enabled: !!userId },
  );

  if (isLoading) return <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">{[1, 2, 3, 4].map((index) => <div key={index} className="aspect-square bg-gray-100 dark:bg-gray-800 rounded-lg animate-pulse" />)}</div>;
  if (!items?.length) return null;

  const isAthlete = userType === 'athlete' || talentType === 'athlete';
  const label = userType === 'venue' ? 'Shop & Offers' : isAthlete ? 'Official Merch' : talentType === 'author_writer' ? 'Books & Creator Shop' : 'Creator Shop';

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2"><ShoppingBag className="h-5 w-5 text-purple-600" /><h2 className="text-lg font-semibold">{label}</h2><Badge variant="secondary" className="text-xs">{items.length} items</Badge></div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
        {items.map((item: any) => {
          const soldOut = item.sellingMethod === 'ologywood' && item.trackInventory && (item.inventoryQuantity ?? 0) <= 0;
          const isBook = item.productCategory === 'book';
          const isDigitalBook = isBook && item.bookFormat === 'ebook';
          return (
            <Link key={item.id} href={merchUrl(item.title, item.id)} className="block rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-600"><Card className="h-full overflow-hidden group transition-shadow hover:shadow-md">
              <div className="relative aspect-square bg-gray-100 dark:bg-gray-800">
                {item.imageUrls?.[0] ? <img src={item.imageUrls[0]} alt={item.title} className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300" /> : <div className="w-full h-full flex items-center justify-center"><ImageIcon className="h-10 w-10 text-gray-300" /></div>}
                <Badge className={`absolute top-2 left-2 text-[10px] ${item.sellingMethod === 'ologywood' ? 'bg-purple-700' : 'bg-slate-800'}`}>{item.sellingMethod === 'ologywood' ? 'Buy on OlogyWood' : 'External store'}</Badge>
                {isBook && <Badge className="absolute bottom-2 left-2 text-[10px] bg-amber-700 gap-1">{isDigitalBook ? <Download className="h-3 w-3" /> : <BookOpen className="h-3 w-3" />}{isDigitalBook ? 'eBook' : item.bookFormat === 'hardcover' ? 'Hardcover' : 'Paperback'}{item.isSigned ? ' · Signed' : ''}</Badge>}
                {item.productCategory === 'merch' && <Badge className="absolute bottom-2 right-2 text-[10px] bg-orange-600">{item.isPreOrder ? 'Pre-order' : 'Available now'}</Badge>}
                {soldOut && <div className="absolute inset-0 bg-black/55 flex items-center justify-center"><Badge className="bg-white text-black">Sold out</Badge></div>}
                <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-center justify-center"><span className="inline-flex items-center rounded-md px-3 py-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity bg-white text-black gap-1.5 text-xs"><Eye className="h-3 w-3" />{isBook ? 'View book' : 'View item'}</span></div>
              </div>
              <CardContent className="p-3">
                <h3 className="font-medium text-sm truncate">{item.title}</h3>
                <p className="text-purple-600 font-bold text-sm mt-0.5">{item.priceDisplay}</p>
                {item.description && <p className="text-xs text-muted-foreground mt-1 line-clamp-2">{item.description}</p>}
                {item.productCategory === 'merch' && item.isPreOrder && formatExpectedDate(item.expectedFulfillmentDate) && <p className="text-[11px] text-orange-700 dark:text-orange-300 mt-2">Expected fulfillment: {formatExpectedDate(item.expectedFulfillmentDate)}</p>}
                {item.sellingMethod === 'ologywood' && <p className="text-[11px] text-muted-foreground mt-2">{isDigitalBook ? 'Secure digital delivery' : item.shippingAvailable && item.pickupAvailable ? 'Shipping or pickup' : item.shippingAvailable ? 'Shipping available' : 'Local pickup'}</p>}
              </CardContent>
            </Card></Link>
          );
        })}
      </div>
    </div>
  );
}

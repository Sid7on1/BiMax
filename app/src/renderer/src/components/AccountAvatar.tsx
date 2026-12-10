import React, { useState } from 'react';
import { UserRound } from 'lucide-react';

export function AccountAvatar({ src, className, iconSize }: {
  src?: string; className: string; iconSize: number;
}): React.ReactElement {
  const [failed, setFailed] = useState(false);
  return <span className={className} aria-hidden>
    {src && !failed
      ? <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <UserRound size={iconSize} />}
  </span>;
}

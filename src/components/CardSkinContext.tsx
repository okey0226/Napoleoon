import { createContext, useContext, type ReactNode } from 'react';

export interface CardSkinContextValue {
  equippedCardSurfaceId: string | null;
  equippedCardBackId: string | null;
}

const CardSkinContext = createContext<CardSkinContextValue>({
  equippedCardSurfaceId: null,
  equippedCardBackId: null,
});

export function CardSkinProvider({
  surfaceId,
  backId,
  children,
}: {
  surfaceId: string | null;
  backId: string | null;
  children: ReactNode;
}) {
  return (
    <CardSkinContext.Provider
      value={{
        equippedCardSurfaceId: surfaceId,
        equippedCardBackId: backId,
      }}
    >
      {children}
    </CardSkinContext.Provider>
  );
}

export function useCardSkin(): CardSkinContextValue {
  return useContext(CardSkinContext);
}

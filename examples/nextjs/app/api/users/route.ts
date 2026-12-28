import { NextRequest, NextResponse } from 'next/server';
import { findUsers } from '../../../src/db';

export async function GET(request: NextRequest) {
  await new Promise((resolve) => setTimeout(resolve, 400));
  const q = request.nextUrl.searchParams.get('q') ?? '';
  return NextResponse.json(findUsers({ q }));
}

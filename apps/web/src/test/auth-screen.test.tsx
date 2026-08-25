import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import AuthScreen from '../components/AuthScreen';

const renderAuth = (mode: 'login' | 'register') => render(
  <MemoryRouter>
    <QueryClientProvider client={new QueryClient()}><AuthScreen mode={mode} /></QueryClientProvider>
  </MemoryRouter>,
);

describe('AuthScreen', () => {
  it('uses a history link from login to registration', () => {
    renderAuth('login');
    expect(screen.getByRole('heading', { name: '继续你的创作' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '免费注册' })).toHaveAttribute('href', '/auth/register');
  });

  it('shows registration-only fields on the registration route', () => {
    renderAuth('register');
    expect(screen.getByRole('heading', { name: '建立你的工作空间' })).toBeInTheDocument();
    expect(screen.getByLabelText('显示名称')).toBeInTheDocument();
  });
});

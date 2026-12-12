// Supabase project settings. The publishable key is meant to be public;
// Row Level Security (schema.sql) protects the data.
export const SUPABASE_URL = "https://mdvqwytsajbzavodkdxz.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_ioyeD-mHX1pGyKQ3JBD26A_O_-NBNv7";

// Supabase Auth needs an email, so usernames are mapped to `${username}@${EMAIL_DOMAIN}`.
// No mail is ever sent (turn OFF "Confirm email" in Supabase). Don't change this after
// people have signed up, or they won't be able to log in.
export const EMAIL_DOMAIN = "example.com";

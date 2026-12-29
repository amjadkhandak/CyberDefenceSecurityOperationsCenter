#!/usr/bin/env node
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { User } from '../models/User.js';

dotenv.config();

const users = [
  // Admins
  {
    username: 'Aziz',
    email: 'aziz@cdsocmp.local',
    password: 'aziz123',
    role: 'admin'
  },
  {
    username: 'Ali',
    email: 'ali@cdsocmp.local',
    password: 'ali123',
    role: 'admin'
  },
  // Regular users
  {
    username: 'Amjad',
    email: 'amjad@example.com',
    password: 'amjad123',
    role: 'user'
  },
  
];

async function connect() {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/test-database';
  await mongoose.connect(uri);
  console.log('Connected to MongoDB database:', mongoose.connection.name);
}

async function seedUsers() {
  try {
    await connect();
    
    // Clear existing users
    await User.deleteMany({});
    console.log('Cleared existing users');
    
    // Hash passwords and create users
    for (const userData of users) {
      const hashedPassword = await bcrypt.hash(userData.password, 12);
      const user = new User({
        username: userData.username,
        email: userData.email,
        password: hashedPassword,
        role: userData.role,
        isActive: true
      });
      await user.save();
      console.log(`Created user: ${userData.username} (${userData.role})`);
    }
    
    console.log('\nSeeding completed!');
    console.log('Admin accounts:');
    console.log('  Aziz / aziz123');
    console.log('  Ali / ali123');
    console.log('\nUser accounts:');
    console.log('  Amjad / amjad123');
    
  } catch (error) {
    console.error('Seeding error:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

seedUsers();

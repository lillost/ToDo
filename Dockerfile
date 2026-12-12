# Define Node.js version
FROM node:26

RUN mkdir -p /home/node/app/node_modules && chown -R node:node /home/node/app

# Create app directory
#WORKDIR /usr/src/app
WORKDIR /home/node/app

# Install app dependencies
# A wildcard is used to ensure both package.json AND package-lock.json are copied
COPY package*.json ./
USER node
RUN npm install

# Bundle app source
#COPY . .
COPY --chown=node:node . .

# Define port to expose application for the outside world.
EXPOSE 8080
CMD [ "node", "server.js" ]
